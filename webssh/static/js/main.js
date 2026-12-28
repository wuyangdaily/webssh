/*jslint browser:true */

var jQuery;
var wssh = {};

(function () {
  var commandInput;
  var commandSend;
  var commandDisconnect;
  var commandHistory = loadCommandHistory();
  var commandHistoryIndex = commandHistory.length;
  var commandBarHeight = 0;

  function loadCommandHistory() {
    try {
      var saved = JSON.parse(
        window.localStorage.getItem('webssh_command_history') || '[]'
      );
      if (Array.isArray(saved)) {
        return saved.filter(function (item) {
          return typeof item === 'string';
        }).slice(-100);
      }
    } catch (e) {
      // Corrupt or unavailable storage: start with empty history.
    }
    return [];
  }

  function saveCommandHistory() {
    try {
      window.localStorage.setItem(
        'webssh_command_history', JSON.stringify(commandHistory)
      );
    } catch (e) {
      // Storage full/blocked: history just stays in memory.
    }
  }

  function getElements() {
    commandInput = document.getElementById('command-input');
    commandSend = document.getElementById('command-send');
    commandDisconnect = document.getElementById('command-disconnect');
    return commandInput && commandSend;
  }

  // Grow the textarea with its content (e.g. a pasted multi-line command)
  // up to the CSS max-height, then let it scroll. A taller bar leaves less
  // room for the terminal, so notify the resize handler when it changes.
  function autoResizeCommandInput() {
    if (!getElements()) {
      return;
    }

    commandInput.style.height = 'auto';
    // scrollHeight excludes the border; add it back (border-box sizing).
    var borderHeight = commandInput.offsetHeight - commandInput.clientHeight;
    commandInput.style.height =
      (commandInput.scrollHeight + borderHeight) + 'px';

    var bar = commandInput.parentNode;
    if (bar && bar.offsetHeight !== commandBarHeight) {
      commandBarHeight = bar.offsetHeight;
      window.dispatchEvent(new window.Event('resize'));
    }
  }

  window.setCommandInputState = function (ready) {
    if (!getElements()) {
      return;
    }

    commandInput.disabled = !ready;
    commandSend.disabled = !ready;
    if (commandDisconnect) {
      commandDisconnect.disabled = !ready;
    }
    var shortcutButtons = document.querySelectorAll('#shortcut-bar button');
    for (var i = 0; i < shortcutButtons.length; i++) {
      shortcutButtons[i].disabled = !ready;
    }
    // Keep the command bar completely hidden until the SSH WebSocket is open.
    commandInput.parentNode.style.display = ready ? 'flex' : 'none';
    commandInput.placeholder = '';
  };

  function sendCommand() {
    if (!getElements() || commandInput.disabled ||
        !window.wssh || typeof window.wssh.send !== 'function') {
      return;
    }

    var command = commandInput.value;
    if (command === null || command === undefined) {
      command = '';
    }

    if (command.trim() !== '') {
      if (!commandHistory.length ||
          commandHistory[commandHistory.length - 1] !== command) {
        commandHistory.push(command);
        if (commandHistory.length > 100) {
          commandHistory.shift();
        }
        saveCommandHistory();
      }
    }

    commandHistoryIndex = commandHistory.length;

    // Send line breaks as Enter presses so multi-line commands keep
    // working, e.g. a trailing backslash continues the command on the
    // next line instead of escaping a space.
    var data = command.replace(/\r\n/g, '\r').replace(/\n/g, '\r');
    if (data.charAt(data.length - 1) !== '\r') {
      data += '\r';
    }

    window.wssh.send(JSON.stringify({
      'data': data
    }));

    commandInput.value = '';
    autoResizeCommandInput();
    commandInput.focus();
  }

  function historyUp() {
    if (!commandHistory.length) {
      return;
    }

    commandHistoryIndex = Math.max(0, commandHistoryIndex - 1);
    commandInput.value = commandHistory[commandHistoryIndex] || '';
    autoResizeCommandInput();
    commandInput.setSelectionRange(
      commandInput.value.length,
      commandInput.value.length
    );
  }

  function historyDown() {
    if (!commandHistory.length) {
      return;
    }

    commandHistoryIndex = Math.min(
      commandHistory.length,
      commandHistoryIndex + 1
    );

    commandInput.value =
      commandHistoryIndex === commandHistory.length
        ? ''
        : (commandHistory[commandHistoryIndex] || '');

    autoResizeCommandInput();
    commandInput.setSelectionRange(
      commandInput.value.length,
      commandInput.value.length
    );
  }

  function initCommandInput() {
    if (!getElements()) {
      return;
    }

    window.setCommandInputState(false);

    commandSend.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      sendCommand();
    });

    if (commandDisconnect) {
      commandDisconnect.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (window.confirm('断开当前 SSH 会话？') &&
            typeof window.disconnectSession === 'function') {
          window.disconnectSession();
        }
      });
    }

    // Shortcut keys send raw control sequences straight to the PTY,
    // like pressing them on a real keyboard. Send on pointerup, not
    // pointerdown: the bar scrolls horizontally, and sending on
    // pointerdown would fire the key at the start of every drag.
    // A tap is a pointerup within a few px of the pointerdown;
    // a drag (or the browser taking over the scroll, which fires
    // pointercancel) sends nothing. preventDefault on pointerdown
    // keeps focus (and the mobile keyboard) in place.
    var shortcutKeys = {
      'esc': '\x1b',
      'tab': '\t',
      'ctrl-c': '\x03',
      'ctrl-d': '\x04',
      'ctrl-z': '\x1a',
      'ctrl-l': '\x0c',
      'up': '\x1b[A',
      'down': '\x1b[B',
      'left': '\x1b[D',
      'right': '\x1b[C',
      'home': '\x1b[H',
      'end': '\x1b[F'
    };
    var lastShortcutAt = 0;
    function sendShortcut(button) {
      var data = shortcutKeys[button.getAttribute('data-key')];
      if (!data || button.disabled ||
          !window.wssh || typeof window.wssh.send !== 'function') {
        return;
      }
      window.wssh.send(JSON.stringify({ 'data': data }));
    }
    var shortcutButtons = document.querySelectorAll('#shortcut-bar button');
    for (var i = 0; i < shortcutButtons.length; i++) {
      (function (button) {
        var pressStart = null;
        button.addEventListener('pointerdown', function (event) {
          event.preventDefault();
          pressStart = { x: event.clientX, y: event.clientY };
        });
        button.addEventListener('pointerup', function (event) {
          event.preventDefault();
          if (!pressStart) {
            return;
          }
          var moved = Math.max(
            Math.abs(event.clientX - pressStart.x),
            Math.abs(event.clientY - pressStart.y)
          );
          pressStart = null;
          // Suppress the click that follows either way: after a tap
          // it would double-send, after a drag it would send the
          // key the drag was meant to avoid.
          lastShortcutAt = Date.now();
          if (moved <= 10) {
            sendShortcut(button);
          }
        });
        button.addEventListener('pointercancel', function () {
          pressStart = null;
          lastShortcutAt = Date.now();
        });
        button.addEventListener('click', function (event) {
          event.preventDefault();
          // Keyboard activation fires click without a pointer tap;
          // ignore the click that follows a tap we already sent.
          if (Date.now() - lastShortcutAt > 500) {
            sendShortcut(button);
          }
        });
      })(shortcutButtons[i]);
    }

    commandInput.addEventListener('input', autoResizeCommandInput);

    // The mobile keyboard opening/closing changes the visible height,
    // but some browsers fire no resize event for it. Nudge the
    // terminal resize handler after the keyboard animation settles.
    ['focus', 'blur'].forEach(function (type) {
      commandInput.addEventListener(type, function () {
        [350, 800].forEach(function (delay) {
          setTimeout(function () {
            window.dispatchEvent(new window.Event('resize'));
          }, delay);
        });
      });
    });

    commandInput.addEventListener('keydown', function (event) {
      var beforeCursor = commandInput.value.slice(
        0, commandInput.selectionStart || 0
      );
      var afterCursor = commandInput.value.slice(
        commandInput.selectionStart || 0
      );

      if (event.key === 'Enter' && !event.shiftKey) {
        // Enter sends; Shift+Enter inserts a line break.
        event.preventDefault();
        sendCommand();
      } else if (event.key === 'ArrowUp' &&
                 beforeCursor.indexOf('\n') === -1) {
        // Only recall history from the first line, so the arrow keys
        // still move the cursor inside a multi-line command.
        event.preventDefault();
        historyUp();
      } else if (event.key === 'ArrowDown' &&
                 afterCursor.indexOf('\n') === -1) {
        event.preventDefault();
        historyDown();
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'l'
      ) {
        event.preventDefault();
        commandInput.value = '';
        autoResizeCommandInput();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCommandInput);
  } else {
    initCommandInput();
  }
}());


jQuery(function ($) {
  var status = $('#status'),
    button = $('.btn-primary'),
    form_container = $('.form-container'),
    waiter = $('#waiter'),
    term_type = $('#term'),
    style = {},
    default_title = 'WebSSH',
    title_element = document.querySelector('title'),
    form_id = '#connect',
    debug = document.querySelector(form_id).noValidate,
    custom_font = document.fonts ? document.fonts.values().next().value : undefined,
    default_fonts,
    DISCONNECTED = 0,
    CONNECTING = 1,
    CONNECTED = 2,
    state = DISCONNECTED,
    messages = { 1: 'This client is connecting ...', 2: 'This client is already connnected.' },
    key_max_size = 16384,
    fields = ['hostname', 'port', 'username'],
    form_keys = fields.concat(['password', 'totp']),
    opts_keys = ['bgcolor', 'title', 'encoding', 'command', 'term', 'fontsize', 'fontcolor', 'cursor'],
    url_form_data = {},
    url_opts_data = {},
    validated_form_data,
    event_origin,
    hostname_tester = /((^\s*((([0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])\.){3}([0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5]))\s*$)|(^\s*((([0-9A-Fa-f]{1,4}:){7}([0-9A-Fa-f]{1,4}|:))|(([0-9A-Fa-f]{1,4}:){6}(:[0-9A-Fa-f]{1,4}|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9A-Fa-f]{1,4}:){5}(((:[0-9A-Fa-f]{1,4}){1,2})|:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9A-Fa-f]{1,4}:){4}(((:[0-9A-Fa-f]{1,4}){1,3})|((:[0-9A-Fa-f]{1,4})?:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9A-Fa-f]{1,4}:){3}(((:[0-9A-Fa-f]{1,4}){1,4})|((:[0-9A-Fa-f]{1,4}){0,2}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9A-Fa-f]{1,4}:){2}(((:[0-9A-Fa-f]{1,4}){1,5})|((:[0-9A-Fa-f]{1,4}){0,3}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9A-Fa-f]{1,4}:){1}(((:[0-9A-Fa-f]{1,4}){1,6})|((:[0-9A-Fa-f]{1,4}){0,4}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(:(((:[0-9A-Fa-f]{1,4}){1,7})|((:[0-9A-Fa-f]{1,4}){0,5}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:)))(%.+)?\s*$))|(^\s*((?=.{1,255}$)(?=.*[A-Za-z].*)[0-9A-Za-z](?:(?:[0-9A-Za-z]|\b-){0,61}[0-9A-Za-z])?(?:\.[0-9A-Za-z](?:(?:[0-9A-Za-z]|\b-){0,61}[0-9A-Za-z])?)*)\s*$)/;


  function store_items(names, data) {
    var i, name, value;

    for (i = 0; i < names.length; i++) {
      name = names[i];
      value = data.get(name);
      if (value) {
        window.localStorage.setItem(name, value);
      }
    }
  }


  function restore_items(names) {
    var i, name, value;

    for (i = 0; i < names.length; i++) {
      name = names[i];
      value = window.localStorage.getItem(name);
      if (value) {
        $('#' + name).val(value);
      }
    }
  }


  function populate_form(data) {
    var names = form_keys.concat(['passphrase']),
      i, name;

    for (i = 0; i < names.length; i++) {
      name = names[i];
      $('#' + name).val(data.get(name));
    }
  }


  // Saved servers (hostname/port/username only, never passwords),
  // most recently used first.
  function load_saved_servers() {
    try {
      var saved = JSON.parse(
        window.localStorage.getItem('webssh_saved_servers') || '[]'
      );
      if (Array.isArray(saved)) {
        return saved.filter(function (server) {
          return server && server.hostname && server.username;
        });
      }
    } catch (e) {
      // Corrupt storage: start empty.
    }
    return [];
  }

  function store_saved_servers(servers) {
    try {
      window.localStorage.setItem(
        'webssh_saved_servers', JSON.stringify(servers.slice(0, 20))
      );
    } catch (e) {
      // Storage blocked: the list just won't persist.
    }
  }

  function remember_server() {
    var server = {
      hostname: window.localStorage.getItem('hostname') || '',
      port: window.localStorage.getItem('port') || '22',
      username: window.localStorage.getItem('username') || ''
    };
    if (!server.hostname || !server.username) {
      return;
    }
    var servers = load_saved_servers().filter(function (saved) {
      return !(saved.hostname === server.hostname &&
               String(saved.port || '22') === String(server.port) &&
               saved.username === server.username);
    });
    servers.unshift(server);
    store_saved_servers(servers);
    render_saved_servers();
  }

  function render_saved_servers() {
    var container = document.getElementById('saved-servers');
    if (!container) {
      return;
    }
    var servers = load_saved_servers();
    if (!servers.length) {
      // Seed the list from the previously remembered single server.
      var hostname = window.localStorage.getItem('hostname');
      var username = window.localStorage.getItem('username');
      if (hostname && username) {
        servers = [{
          hostname: hostname,
          port: window.localStorage.getItem('port') || '22',
          username: username
        }];
        store_saved_servers(servers);
      }
    }

    container.innerHTML = '';
    container.style.display = servers.length ? 'flex' : 'none';

    servers.forEach(function (server) {
      var chip = document.createElement('span');
      chip.className = 'saved-server';

      var pick = document.createElement('button');
      pick.type = 'button';
      pick.textContent = server.username + '@' + server.hostname +
        ':' + (server.port || '22');
      pick.addEventListener('click', function () {
        $('#hostname').val(server.hostname);
        $('#port').val(server.port || '22');
        $('#username').val(server.username);
        $('#password').val('').focus();
      });

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'saved-server-delete';
      remove.textContent = '×';
      remove.title = '删除这台服务器';
      remove.addEventListener('click', function () {
        store_saved_servers(load_saved_servers().filter(function (saved) {
          return saved !== server &&
            !(saved.hostname === server.hostname &&
              String(saved.port || '22') ===
                String(server.port || '22') &&
              saved.username === server.username);
        }));
        render_saved_servers();
      });

      chip.appendChild(pick);
      chip.appendChild(remove);
      container.appendChild(chip);
    });
  }


  // The worker id of the live session, kept in sessionStorage so a
  // page refresh resumes the same SSH session instead of logging in
  // again. Cleared when the session ends for good.
  function store_session(msg) {
    try {
      window.sessionStorage.setItem('webssh_session', JSON.stringify({
        id: msg.id,
        encoding: msg.encoding || 'utf-8',
        title: default_title
      }));
    } catch (e) {
      // Storage blocked: refresh just won't resume.
    }
  }

  function load_session() {
    try {
      var saved = JSON.parse(
        window.sessionStorage.getItem('webssh_session') || 'null'
      );
      if (saved && saved.id) {
        return saved;
      }
    } catch (e) {
      // Corrupt storage: no session to resume.
    }
    return null;
  }

  function clear_session() {
    try {
      window.sessionStorage.removeItem('webssh_session');
    } catch (e) {
      // Nothing to clear.
    }
  }


  function get_object_length(object) {
    return Object.keys(object).length;
  }


  function decode_uri_component(uri) {
    try {
      return decodeURIComponent(uri);
    } catch (e) {
      console.error(e);
    }
    return '';
  }


  function decode_password(encoded) {
    try {
      return window.atob(encoded);
    } catch (e) {
      console.error(e);
    }
    return null;
  }


  function parse_url_data(string, form_keys, opts_keys, form_map, opts_map) {
    var i, pair, key, val,
      arr = string.split('&');

    for (i = 0; i < arr.length; i++) {
      pair = arr[i].split('=');
      key = pair[0].trim().toLowerCase();
      val = pair.slice(1).join('=').trim();

      if (form_keys.indexOf(key) >= 0) {
        form_map[key] = val;
      } else if (opts_keys.indexOf(key) >= 0) {
        opts_map[key] = val;
      }
    }

    if (form_map.password) {
      form_map.password = decode_password(form_map.password);
    }
  }


  function parse_xterm_style() {
    var text = $('.xterm-helpers style').text();
    var arr = text.split('xterm-normal-char{width:');
    style.width = parseFloat(arr[1]);
    arr = text.split('div{height:');
    style.height = parseFloat(arr[1]);
  }


  function get_cell_size(term) {
    style.width = term._core._renderService._renderer.dimensions.actualCellWidth;
    style.height = term._core._renderService._renderer.dimensions.actualCellHeight;
  }


  function toggle_fullscreen(term) {
    $('#terminal .terminal').toggleClass('fullscreen');
    term.fitAddon.fit();
  }


  // On touch devices the terminal keeps the largest viewport height
  // seen at the current width, so opening the keyboard does not shrink
  // the PTY rows (which would move the cursor up and leave black space
  // below it after the keyboard closes). The terminal element is
  // shifted up instead; see sync_viewport_position.
  var stable_viewport_height = 0;
  var stable_viewport_width = 0;

  function stable_viewport_height_now() {
    var height = window.visualViewport
      ? window.visualViewport.height
      : window.innerHeight;

    if (!window.matchMedia('(pointer: coarse)').matches) {
      return height;
    }

    if (window.innerWidth !== stable_viewport_width) {
      stable_viewport_width = window.innerWidth;
      stable_viewport_height = height;
    } else {
      stable_viewport_height = Math.max(
        stable_viewport_height, height, window.innerHeight
      );
    }
    return stable_viewport_height;
  }


  function current_geometry(term) {
    if (!style.width || !style.height) {
      try {
        get_cell_size(term);
      } catch (TypeError) {
        parse_xterm_style();
      }
    }

    var cols = parseInt(window.innerWidth / style.width, 10) - 1;
    var commandBar = document.getElementById('command-bar');
    var reservedHeight = commandBar ? commandBar.offsetHeight + 20 : 0;
    var viewportHeight = stable_viewport_height_now();
    var rows = parseInt((viewportHeight - reservedHeight) / style.height, 10);
    rows = Math.max(rows, 1);
    return { 'cols': cols, 'rows': rows };
  }


  function resize_terminal(term) {
    var geometry = current_geometry(term);
    term.on_resize(geometry.cols, geometry.rows);
  }


  function set_backgound_color(term, color) {
    term.setOption('theme', {
      background: color
    });
  }

  function set_font_color(term, color) {
    term.setOption('theme', {
      foreground: color
    });
  }

  function custom_font_is_loaded() {
    if (!custom_font) {
      console.log('No custom font specified.');
    } else {
      console.log('Status of custom font ' + custom_font.family + ': ' + custom_font.status);
      if (custom_font.status === 'loaded') {
        return true;
      }
      if (custom_font.status === 'unloaded') {
        return false;
      }
    }
  }

  function update_font_family(term) {
    if (term.font_family_updated) {
      console.log('Already using custom font family');
      return;
    }

    if (!default_fonts) {
      default_fonts = term.getOption('fontFamily');
    }

    if (custom_font_is_loaded()) {
      var new_fonts = custom_font.family + ', ' + default_fonts;
      term.setOption('fontFamily', new_fonts);
      term.font_family_updated = true;
      console.log('Using custom font family ' + new_fonts);
    }
  }


  function reset_font_family(term) {
    if (!term.font_family_updated) {
      console.log('Already using default font family');
      return;
    }

    if (default_fonts) {
      term.setOption('fontFamily', default_fonts);
      term.font_family_updated = false;
      console.log('Using default font family ' + default_fonts);
    }
  }


  function format_geometry(cols, rows) {
    return JSON.stringify({ 'cols': cols, 'rows': rows });
  }


  function read_as_text_with_decoder(file, callback, decoder) {
    var reader = new window.FileReader();

    if (decoder === undefined) {
      decoder = new window.TextDecoder('utf-8', { 'fatal': true });
    }

    reader.onload = function () {
      var text;
      try {
        text = decoder.decode(reader.result);
      } catch (TypeError) {
        console.log('Decoding error happened.');
      } finally {
        if (callback) {
          callback(text);
        }
      }
    };

    reader.onerror = function (e) {
      console.error(e);
    };

    reader.readAsArrayBuffer(file);
  }


  function read_as_text_with_encoding(file, callback, encoding) {
    var reader = new window.FileReader();

    if (encoding === undefined) {
      encoding = 'utf-8';
    }

    reader.onload = function () {
      if (callback) {
        callback(reader.result);
      }
    };

    reader.onerror = function (e) {
      console.error(e);
    };

    reader.readAsText(file, encoding);
  }


  function read_file_as_text(file, callback, decoder) {
    if (!window.TextDecoder) {
      read_as_text_with_encoding(file, callback, decoder);
    } else {
      read_as_text_with_decoder(file, callback, decoder);
    }
  }


  function reset_wssh() {
    var name;

    for (name in wssh) {
      if (wssh.hasOwnProperty(name) && name !== 'connect') {
        delete wssh[name];
      }
    }
  }


  function log_status(text, to_populate) {
    console.log(text);
    status.html(text.split('\n').join('<br/>'));

    if (to_populate && validated_form_data) {
      populate_form(validated_form_data);
      validated_form_data = undefined;
    }

    if (waiter.css('display') !== 'none') {
      waiter.hide();
    }

    if (form_container.css('display') === 'none') {
      form_container.show();
    }
  }


  function ajax_complete_callback(resp) {
    button.prop('disabled', false);

    if (resp.status !== 200) {
      log_status(resp.status + ': ' + resp.statusText, true);
      state = DISCONNECTED;
      return;
    }

    var msg = resp.responseJSON;
    if (!msg.id) {
      log_status(msg.status, true);
      state = DISCONNECTED;
      return;
    }

    store_session(msg);
    remember_server();
    start_session(msg, false);
  }


  function start_session(msg, resumed_from_storage) {
    var ws_url = window.location.href.split(/\?|#/, 1)[0].replace('http', 'ws'),
      join = (ws_url[ws_url.length - 1] === '/' ? '' : '/'),
      url = ws_url + join + 'ws?id=' + msg.id,
      sock = null,
      reconnect_timer = null,
      reconnect_delay = 1000,
      disconnected_since = null,
      first_open = true,
      session_over = false,
      encoding = 'utf-8',
      decoder = window.TextDecoder ? new window.TextDecoder(encoding) : encoding,
      terminal = document.getElementById('terminal'),
      termOptions = {
        cursorBlink: true,
        theme: {
          background: url_opts_data.bgcolor || 'black',
          foreground: url_opts_data.fontcolor || 'white',
          cursor: url_opts_data.cursor || url_opts_data.fontcolor || 'white'
        }
      };

    if (url_opts_data.fontsize) {
      var fontsize = window.parseInt(url_opts_data.fontsize);
      if (fontsize && fontsize > 0) {
        termOptions.fontSize = fontsize;
      }
    }

    var term = new window.Terminal(termOptions);

    term.fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(term.fitAddon);

    console.log(url);
    if (!msg.encoding) {
      console.log('Unable to detect the default encoding of your server');
      msg.encoding = encoding;
    } else {
      console.log('The deault encoding of your server is ' + msg.encoding);
    }

    function term_write(text) {
      if (term) {
        term.write(text);
        if (!term.resized) {
          resize_terminal(term);
          term.resized = true;
        }
      }
    }

    function set_encoding(new_encoding) {
      // for console use
      if (!new_encoding) {
        console.log('An encoding is required');
        return;
      }

      if (!window.TextDecoder) {
        decoder = new_encoding;
        encoding = decoder;
        console.log('Set encoding to ' + encoding);
      } else {
        try {
          decoder = new window.TextDecoder(new_encoding);
          encoding = decoder.encoding;
          console.log('Set encoding to ' + encoding);
        } catch (RangeError) {
          console.log('Unknown encoding ' + new_encoding);
          return false;
        }
      }
    }

    wssh.set_encoding = set_encoding;

    if (url_opts_data.encoding) {
      if (set_encoding(url_opts_data.encoding) === false) {
        set_encoding(msg.encoding);
      }
    } else {
      set_encoding(msg.encoding);
    }


    wssh.geometry = function () {
      // for console use
      var geometry = current_geometry(term);
      console.log('Current window geometry: ' + JSON.stringify(geometry));
    };

    wssh.send = function (data) {
      // for console use
      if (!sock || sock.readyState !== window.WebSocket.OPEN) {
        console.log('Websocket was already closed');
        return;
      }

      if (typeof data !== 'string') {
        console.log('Only string is allowed');
        return;
      }

      var is_protocol_message = false;
      try {
        var parsed = JSON.parse(data);
        if (parsed !== null &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed)) {
          is_protocol_message = true;
        }
      } catch (SyntaxError) {
      }

      if (is_protocol_message) {
        sock.send(data);
      } else {
        data = data.replace(/[\r\n]+$/, '') + '\r';
        sock.send(JSON.stringify({ 'data': data }));
      }
    };

    wssh.reset_encoding = function () {
      // for console use
      if (encoding === msg.encoding) {
        console.log('Already reset to ' + msg.encoding);
      } else {
        set_encoding(msg.encoding);
      }
    };

    wssh.resize = function (cols, rows) {
      // for console use
      if (term === undefined) {
        console.log('Terminal was already destroryed');
        return;
      }

      var valid_args = false;

      if (cols > 0 && rows > 0) {
        var geometry = current_geometry(term);
        if (cols <= geometry.cols && rows <= geometry.rows) {
          valid_args = true;
        }
      }

      if (!valid_args) {
        console.log('Unable to resize terminal to geometry: ' + format_geometry(cols, rows));
      } else {
        term.on_resize(cols, rows);
      }
    };

    wssh.set_bgcolor = function (color) {
      set_backgound_color(term, color);
    };

    wssh.set_fontcolor = function (color) {
      set_font_color(term, color);
    };

    wssh.custom_font = function () {
      update_font_family(term);
    };

    wssh.default_font = function () {
      reset_font_family(term);
    };

    term.on_resize = function (cols, rows) {
      if (cols !== this.cols || rows !== this.rows) {
        console.log('Resizing terminal to geometry: ' + format_geometry(cols, rows));
        this.resize(cols, rows);
        if (sock && sock.readyState === window.WebSocket.OPEN) {
          sock.send(JSON.stringify({ 'resize': [cols, rows] }));
        }
      }
    };

    term.onData(function (data) {
      // console.log(data);
      if (sock && sock.readyState === window.WebSocket.OPEN) {
        sock.send(JSON.stringify({ 'data': data }));
      }
    });

    // Close reasons after which the SSH session is gone for good and
    // reconnecting makes no sense. Anything else (network drop, ping
    // timeout, proxy close) is retried: the server keeps the session
    // for a while and this page resumes it with the same worker id.
    var final_close_reasons = [
      'chan closed',
      'chan error on reading',
      'chan error on writing',
      'error event occurred',
      'worker recycled',
      'resume timeout',
      'Websocket authentication failed.',
      'No worker found',
      'Worker closed',
      'disconnected by user'
    ];

    function end_session(reason) {
      session_over = true;
      clear_session();
      window.disconnectSession = null;
      if (resumed_from_storage && first_open &&
          (reason === 'Websocket authentication failed.' ||
           reason === 'No worker found' ||
           reason === 'resume timeout')) {
        // The stored session expired while the page was away.
        reason = '之前的会话已过期，请重新连接。';
      }
      if (reason === 'disconnected by user') {
        reason = '';
      }
      if (reconnect_timer) {
        clearTimeout(reconnect_timer);
        reconnect_timer = null;
      }
      if (window.setCommandInputState) {
        window.setCommandInputState(false);
      }
      waiter.hide().text('正在建立连接...');
      var bar = document.getElementById('command-bar');
      if (bar) {
        bar.style.removeProperty('bottom');
      }
      document.querySelector('.github-corner').classList.remove('hidden');
      if (term) {
        term.dispose();
        term = undefined;
      }
      sock = null;
      reset_wssh();
      log_status(reason || '', true);
      state = DISCONNECTED;
      default_title = 'WebSSH';
      title_element.text = default_title;
    }

    function schedule_reconnect() {
      if (session_over || reconnect_timer) {
        return;
      }
      if (disconnected_since === null) {
        disconnected_since = Date.now();
      }
      // Give up after 30 minutes, matching the server-side window.
      if (Date.now() - disconnected_since > 30 * 60 * 1000) {
        end_session('Connection lost. Please reconnect.');
        return;
      }

      if (window.setCommandInputState) {
        window.setCommandInputState(false);
      }
      waiter.text('连接已断开，正在重连…').show();

      reconnect_timer = setTimeout(function () {
        reconnect_timer = null;
        connect_ws();
      }, reconnect_delay);
      reconnect_delay = Math.min(reconnect_delay * 2, 30000);
    }

    function connect_ws() {
      if (session_over) {
        return;
      }
      if (sock && (sock.readyState === window.WebSocket.OPEN ||
                   sock.readyState === window.WebSocket.CONNECTING)) {
        return;
      }

      sock = new window.WebSocket(url);

      sock.onopen = function () {
        if (session_over) {
          sock.close();
          return;
        }
        reconnect_delay = 1000;
        disconnected_since = null;

        if (window.setCommandInputState) {
          window.setCommandInputState(true);
        }

        waiter.hide();
        document.querySelector('.github-corner').classList.add('hidden');

        if (first_open) {
          first_open = false;
          term.open(terminal);
          toggle_fullscreen(term);
          sync_viewport_position();
          update_font_family(term);
          term.focus();
          if (url_opts_data.command && !resumed_from_storage) {
            setTimeout(function () {
              if (sock && sock.readyState === window.WebSocket.OPEN) {
                sock.send(JSON.stringify(
                  { 'data': url_opts_data.command + '\r' }
                ));
              }
            }, 500);
          }
        } else {
          // Resumed session: buffered output is replayed by the
          // server; a resize makes the shell redraw its prompt.
          term.resized = false;
          resize_terminal(term);
        }

        state = CONNECTED;
        title_element.text = url_opts_data.title || default_title;
      };

      sock.onmessage = function (msg) {
        read_file_as_text(msg.data, term_write, decoder);
      };

      sock.onerror = function (e) {
        // onclose follows and decides whether to reconnect.
        console.error(e);
      };

      sock.onclose = function (e) {
        if (session_over) {
          return;
        }
        if (final_close_reasons.indexOf(e.reason) >= 0) {
          end_session(e.reason);
        } else {
          schedule_reconnect();
        }
      };
    }

    // Timers are throttled or frozen while the page is backgrounded,
    // so retry immediately when it becomes visible or back online.
    function reconnect_now() {
      if (session_over || disconnected_since === null) {
        return;
      }
      if (reconnect_timer) {
        clearTimeout(reconnect_timer);
        reconnect_timer = null;
      }
      reconnect_delay = 1000;
      connect_ws();
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        reconnect_now();
      }
    });
    window.addEventListener('online', reconnect_now);

    // Explicit disconnect: tell the server to end the SSH session
    // (not keep it for resume), then return to the login form.
    window.disconnectSession = function () {
      if (session_over) {
        return;
      }
      var current = sock;
      if (current && current.readyState === window.WebSocket.OPEN) {
        current.send(JSON.stringify({ 'close': true }));
      }
      end_session('');
      if (current) {
        current.close();
      }
    };

    connect_ws();

    // When the mobile keyboard opens, the browser scrolls the visual
    // viewport down to reveal the command bar, while the fixed
    // terminal stays anchored to the layout viewport: its canvas ends
    // up above the visible area and only black background shows.
    // Align the terminal and the command bar with the visual viewport.
    function sync_viewport_position() {
      if (!window.visualViewport) {
        return;
      }
      var vv = window.visualViewport;
      var bottom_gap = Math.max(
        0, window.innerHeight - vv.offsetTop - vv.height
      );
      var bar = document.getElementById('command-bar');
      var bar_height = bar ? bar.offsetHeight : 52;
      var bar_bottom = window.matchMedia('(max-width: 768px)').matches
        ? 8 : 12;

      var term_element = document.querySelector('#terminal .xterm');
      if (term_element) {
        // Keep the full-height terminal's bottom edge aligned with
        // the visible area's bottom: shift it up by however much the
        // keyboard covers, instead of shrinking its rows.
        var top = vv.offsetTop + vv.height -
          stable_viewport_height_now();
        term_element.style.setProperty('top', top + 'px', 'important');
        term_element.style.setProperty(
          'bottom', (bottom_gap + bar_height + 18) + 'px', 'important'
        );
      }
      if (bar) {
        bar.style.setProperty(
          'bottom', (bottom_gap + bar_bottom) + 'px', 'important'
        );
      }
    }

    var resize_timer = null;
    function schedule_resize_terminal() {
      sync_viewport_position();
      if (resize_timer) {
        clearTimeout(resize_timer);
      }
      // Debounce: keyboard animations fire many viewport changes, and
      // each terminal resize also resizes the remote PTY.
      resize_timer = setTimeout(function () {
        resize_timer = null;
        if (term) {
          resize_terminal(term);
        }
      }, 100);
    }

    $(window).resize(schedule_resize_terminal);
    if (window.visualViewport) {
      window.visualViewport.addEventListener(
        'resize', schedule_resize_terminal
      );
      // Scrolling the visual viewport (keyboard reveal) only moves
      // the visible area; reposition without resizing the PTY.
      window.visualViewport.addEventListener(
        'scroll', sync_viewport_position
      );
    }
  }


  function wrap_object(opts) {
    var obj = {};

    obj.get = function (attr) {
      return opts[attr] || '';
    };

    obj.set = function (attr, val) {
      opts[attr] = val;
    };

    return obj;
  }


  function clean_data(data) {
    var i, attr, val;
    var attrs = form_keys.concat(['privatekey', 'passphrase']);

    for (i = 0; i < attrs.length; i++) {
      attr = attrs[i];
      val = data.get(attr);
      if (typeof val === 'string') {
        data.set(attr, val.trim());
      }
    }
  }


  function validate_form_data(data) {
    clean_data(data);

    var hostname = data.get('hostname'),
      port = data.get('port'),
      username = data.get('username'),
      pk = data.get('privatekey'),
      result = {
        valid: false,
        data: data,
        title: ''
      },
      errors = [], size;

    if (!hostname) {
      errors.push('Value of hostname is required.');
    } else {
      if (!hostname_tester.test(hostname)) {
        errors.push('Invalid hostname: ' + hostname);
      }
    }

    if (!port) {
      port = 22;
    } else {
      if (!(port > 0 && port <= 65535)) {
        errors.push('Invalid port: ' + port);
      }
    }

    if (!username) {
      errors.push('Value of username is required.');
    }

    if (pk) {
      size = pk.size || pk.length;
      if (size > key_max_size) {
        errors.push('Invalid private key: ' + pk.name || '');
      }
    }

    if (!errors.length || debug) {
      result.valid = true;
      result.title = username + '@' + hostname + ':' + port;
    }
    result.errors = errors;

    return result;
  }

  // Fix empty input file ajax submission error for safari 11.x
  function disable_file_inputs(inputs) {
    var i, input;

    for (i = 0; i < inputs.length; i++) {
      input = inputs[i];
      if (input.files.length === 0) {
        input.setAttribute('disabled', '');
      }
    }
  }


  function enable_file_inputs(inputs) {
    var i;

    for (i = 0; i < inputs.length; i++) {
      inputs[i].removeAttribute('disabled');
    }
  }


  function connect_without_options() {
    // use data from the form
    var form = document.querySelector(form_id),
      inputs = form.querySelectorAll('input[type="file"]'),
      url = form.action,
      data, pk;

    disable_file_inputs(inputs);
    data = new FormData(form);
    pk = data.get('privatekey');
    enable_file_inputs(inputs);

    function ajax_post() {
      status.text('');
      button.prop('disabled', true);

      $.ajax({
        url: url,
        type: 'post',
        data: data,
        complete: ajax_complete_callback,
        cache: false,
        contentType: false,
        processData: false
      });
    }

    var result = validate_form_data(data);
    if (!result.valid) {
      log_status(result.errors.join('\n'));
      return;
    }

    if (pk && pk.size && !debug) {
      read_file_as_text(pk, function (text) {
        if (text === undefined) {
          log_status('Invalid private key: ' + pk.name);
        } else {
          ajax_post();
        }
      });
    } else {
      ajax_post();
    }

    return result;
  }


  function connect_with_options(data) {
    // use data from the arguments
    var form = document.querySelector(form_id),
      url = data.url || form.action,
      _xsrf = form.querySelector('input[name="_xsrf"]');

    var result = validate_form_data(wrap_object(data));
    if (!result.valid) {
      log_status(result.errors.join('\n'));
      return;
    }

    data.term = term_type.val();
    data._xsrf = _xsrf.value;
    if (event_origin) {
      data._origin = event_origin;
    }

    status.text('');
    button.prop('disabled', true);

    $.ajax({
      url: url,
      type: 'post',
      data: data,
      complete: ajax_complete_callback
    });

    return result;
  }


  function connect(hostname, port, username, password, privatekey, passphrase, totp) {
    // for console use
    var result, opts;

    if (state !== DISCONNECTED) {
      console.log(messages[state]);
      return;
    }

    if (hostname === undefined) {
      result = connect_without_options();
    } else {
      if (typeof hostname === 'string') {
        opts = {
          hostname: hostname,
          port: port,
          username: username,
          password: password,
          privatekey: privatekey,
          passphrase: passphrase,
          totp: totp
        };
      } else {
        opts = hostname;
      }

      result = connect_with_options(opts);
    }

    if (result) {
      state = CONNECTING;
      default_title = result.title;
      if (hostname) {
        validated_form_data = result.data;
      }
      store_items(fields, result.data);
    }
  }

  wssh.connect = connect;

  $(form_id).submit(function (event) {
    event.preventDefault();
    connect();
  });


  function cross_origin_connect(event) {
    console.log(event.origin);
    var prop = 'connect',
      args;

    try {
      args = JSON.parse(event.data);
    } catch (SyntaxError) {
      args = event.data.split('|');
    }

    if (!Array.isArray(args)) {
      args = [args];
    }

    try {
      event_origin = event.origin;
      wssh[prop].apply(wssh, args);
    } finally {
      event_origin = undefined;
    }
  }

  window.addEventListener('message', cross_origin_connect, false);

  if (document.fonts) {
    document.fonts.ready.then(
      function () {
        if (custom_font_is_loaded() === false) {
          document.body.style.fontFamily = custom_font.family;
        }
      }
    );
  }


  parse_url_data(
    decode_uri_component(window.location.search.substring(1)) + '&' + decode_uri_component(window.location.hash.substring(1)),
    form_keys, opts_keys, url_form_data, url_opts_data
  );
  // console.log(url_form_data);
  // console.log(url_opts_data);

  if (url_opts_data.term) {
    term_type.val(url_opts_data.term);
  }

  if (url_form_data.password === null) {
    log_status('Password via url must be encoded in base64.');
  } else {
    if (get_object_length(url_form_data)) {
      waiter.show();
      connect(url_form_data);
    } else {
      restore_items(fields);
      render_saved_servers();
      var saved_session = load_session();
      if (saved_session) {
        // Page was refreshed mid-session: resume the same SSH
        // session instead of showing the login form.
        state = CONNECTING;
        default_title = saved_session.title || default_title;
        waiter.text('正在恢复会话…').show();
        start_session(saved_session, true);
      } else {
        form_container.show();
      }
    }
  }

});
