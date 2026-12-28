FROM python:3.15-alpine

LABEL maintainer='<author>'
ARG VERSION=dev
LABEL version=$VERSION
ENV TZ=Asia/Shanghai

ADD . /code
WORKDIR /code
RUN \
  apk add --no-cache libc-dev libffi-dev gcc && \
  pip install -r requirements.txt --no-cache-dir && \
  apk del gcc libc-dev libffi-dev && \
  addgroup webssh && \
  adduser -Ss /bin/false -g webssh webssh && \
  chown -R webssh:webssh /code

EXPOSE 8888/tcp
USER webssh
CMD ["python", "run.py", "--delay=10", "--encoding=utf-8", "--fbidhttp=False", "--maxconn=20", "--policy=warning", "--redirect=False", "--timeout=10", "--xheaders", "--wpintvl=20"]
