import logging
try:
    import secrets
except ImportError:
    secrets = None
import tornado.websocket

from uuid import uuid4
from tornado.ioloop import IOLoop
from tornado.iostream import _ERRNO_CONNRESET
from tornado.util import errno_from_exception


BUF_SIZE = 32 * 1024
# How long an SSH session is kept after its websocket disconnects, so the
# page can reconnect and resume it instead of logging in again.
RESUME_TIMEOUT = 30 * 60
# Cap on terminal output buffered while no websocket is attached.
OUTPUT_BUFFER_SIZE = 256 * 1024
clients = {}  # {ip: {id: worker}}


def clear_worker(worker, clients):
    ip = worker.src_addr[0]
    workers = clients.get(ip)
    assert worker.id in workers
    workers.pop(worker.id)

    if not workers:
        clients.pop(ip)
        if not clients:
            clients.clear()


def recycle_worker(worker):
    # Only reap sessions whose websocket never connected. A session that
    # connected and then dropped is kept for RESUME_TIMEOUT instead.
    if worker.handler or worker.ever_attached:
        return
    logging.warning('Recycling worker {}'.format(worker.id))
    worker.close(reason='worker recycled')


class Worker(object):
    def __init__(self, loop, ssh, chan, dst_addr):
        self.loop = loop
        self.ssh = ssh
        self.chan = chan
        self.dst_addr = dst_addr
        self.fd = chan.fileno()
        self.id = self.gen_id()
        self.data_to_dst = []
        self.handler = None
        self.mode = IOLoop.READ
        self.closed = False
        self.ever_attached = False
        self.fd_registered = False
        self.output_buffer = bytearray()
        self.detach_generation = 0

    def __call__(self, fd, events):
        if events & IOLoop.READ:
            self.on_read()
        if events & IOLoop.WRITE:
            self.on_write()
        if events & IOLoop.ERROR:
            self.close(reason='error event occurred')

    @classmethod
    def gen_id(cls):
        return secrets.token_urlsafe(nbytes=32) if secrets else uuid4().hex

    def set_handler(self, handler):
        # Attach (or re-attach after a disconnect) a websocket handler,
        # replacing any previous one, and replay buffered output.
        if self.handler is not None and self.handler is not handler:
            old_handler = self.handler
            self.handler = None
            old_handler.close(reason='replaced by new connection')

        self.handler = handler
        self.ever_attached = True
        self.detach_generation += 1

        if self.output_buffer:
            data = bytes(self.output_buffer)
            try:
                handler.write_message(data, binary=True)
            except tornado.websocket.WebSocketClosedError:
                self.detach(handler)
            else:
                self.output_buffer = bytearray()

    def detach(self, handler):
        # The websocket went away; keep the SSH session alive for a
        # while so the page can reconnect and resume it.
        if self.closed or self.handler is not handler:
            return

        self.handler = None
        self.detach_generation += 1
        generation = self.detach_generation
        logging.info(
            'Worker {} detached, keeping session for {}s'.format(
                self.id, RESUME_TIMEOUT
            )
        )
        self.loop.call_later(
            RESUME_TIMEOUT, self.expire_detached, generation
        )

    def expire_detached(self, generation):
        if self.closed or self.handler is not None:
            return
        if generation != self.detach_generation:
            return
        logging.warning(
            'Worker {} not resumed within {}s'.format(
                self.id, RESUME_TIMEOUT
            )
        )
        self.close(reason='resume timeout')

    def update_handler(self, mode):
        if self.mode != mode:
            self.loop.update_handler(self.fd, mode)
            self.mode = mode
        if mode == IOLoop.WRITE:
            self.loop.call_later(0.1, self, self.fd, IOLoop.WRITE)

    def buffer_output(self, data):
        self.output_buffer += data
        overflow = len(self.output_buffer) - OUTPUT_BUFFER_SIZE
        if overflow > 0:
            del self.output_buffer[:overflow]

    def on_read(self):
        logging.debug('worker {} on read'.format(self.id))
        try:
            data = self.chan.recv(BUF_SIZE)
        except (OSError, IOError) as e:
            logging.error(e)
            if self.chan.closed or errno_from_exception(e) in _ERRNO_CONNRESET:
                self.close(reason='chan error on reading')
        else:
            logging.debug('{!r} from {}:{}'.format(data, *self.dst_addr))
            if not data:
                self.close(reason='chan closed')
                return

            if self.handler is None:
                self.buffer_output(data)
                return

            logging.debug('{!r} to {}:{}'.format(data, *self.handler.src_addr))
            try:
                self.handler.write_message(data, binary=True)
            except tornado.websocket.WebSocketClosedError:
                self.buffer_output(data)
                self.detach(self.handler)

    def on_write(self):
        logging.debug('worker {} on write'.format(self.id))
        if not self.data_to_dst:
            return

        data = ''.join(self.data_to_dst)
        logging.debug('{!r} to {}:{}'.format(data, *self.dst_addr))

        try:
            sent = self.chan.send(data)
        except (OSError, IOError) as e:
            logging.error(e)
            if self.chan.closed or errno_from_exception(e) in _ERRNO_CONNRESET:
                self.close(reason='chan error on writing')
            else:
                self.update_handler(IOLoop.WRITE)
        else:
            self.data_to_dst = []
            data = data[sent:]
            if data:
                self.data_to_dst.append(data)
                self.update_handler(IOLoop.WRITE)
            else:
                self.update_handler(IOLoop.READ)

    def close(self, reason=None):
        if self.closed:
            return
        self.closed = True

        logging.info(
            'Closing worker {} with reason: {}'.format(self.id, reason)
        )
        if self.fd_registered:
            self.loop.remove_handler(self.fd)
            self.fd_registered = False
        if self.handler:
            handler = self.handler
            self.handler = None
            handler.close(reason=reason)
        self.chan.close()
        self.ssh.close()
        logging.info('Connection to {}:{} lost'.format(*self.dst_addr))

        clear_worker(self, clients)
        logging.debug(clients)
