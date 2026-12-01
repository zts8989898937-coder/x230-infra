'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

// Exercise the actual server functions with in-memory files/upstream, so this
// regression does not require a listening port, credentials, or user sessions.
function fixture() {
  const server = readFileSync(__dirname + '/server.js', 'utf8');
  const lifecycle = server.slice(server.indexOf('const sseClients ='), server.indexOf('function handleEvents('));
  const proxy = server.slice(server.indexOf('function proxyHttp('), server.indexOf('function sanitizeUploadName('));
  let predictor = 'first predictor contents';
  let watcher;
  const scheduled = [];
  const writes = [];
  const html = '<html><head></head><body></body></html>';
  const context = vm.createContext({
    Buffer, crypto, path, ROOT: '/fixture', INDEX_PATH: '/fixture/index.html',
    INLINE_PREDICT_PATH: '/fixture/inline-predict.js', TTY_PATCH_SNIPPET: '<style>fixture</style>',
    TTY_HOST: '127.0.0.1', TTY_PORT: 1, USER: 'fixture', ttyHeaders: [],
    zlib: require('node:zlib'),
    fs: {
      statSync() { return { size: html.length, mtimeMs: 1 }; },
      readFileSync(file) { return Buffer.from(file.endsWith('inline-predict.js') ? predictor : html); },
      readFile(_file, _encoding, cb) { cb(null, html); },
      watch(_root, cb) { watcher = cb; return { on() {}, close() {} }; }
    },
    setTimeout(fn) { scheduled.push(fn); return scheduled.length; },
    clearTimeout() {}, setInterval() { return { unref() {} }; },
    http: {
      request(_options, cb) {
        const up = new EventEmitter();
        up.setTimeout = () => {};
        up.destroy = () => {};
        up.end = () => {
          const response = new EventEmitter();
          response.headers = { 'content-type': 'text/html' };
          response.statusCode = 200;
          cb(response);
          response.emit('data', Buffer.from(html));
          response.emit('end');
        };
        return up;
      }
    }
  });
  vm.runInContext(lifecycle + '\n' + proxy, context);
  vm.runInContext('sseClients.add({write(message) { fixtureWrites.push(message); }});', Object.assign(context, { fixtureWrites: writes }));
  const response = () => ({
    once() {},
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; }
  });
  return {
    context, writes, scheduled,
    setPredictor: value => { predictor = value; },
    refresh: notify => vm.runInContext('refreshIndexVer(' + notify + '); indexVer', context),
    watch: filename => watcher('change', filename),
    page() { const res = response(); context.serveIndex({ headers: {} }, res); return res; },
    tty() { const res = response(); context.proxyHttp({ url: '/tty/?arg=fixture', method: 'GET', headers: {} }, res); return res; }
  };
}

test('predictor-only edits change the page version and notify existing SSE clients', () => {
  const app = fixture();
  const initial = app.refresh(false);
  app.setPredictor('second predictor contents');
  const next = app.refresh(true);
  assert.notEqual(next, initial);
  assert.deepEqual(app.writes, ['data: ' + next + '\n\n']);
  assert.equal(app.refresh(true), next);
  assert.equal(app.writes.length, 1);
});

test('the file watcher schedules refreshes for predictor edits', () => {
  const app = fixture();
  app.watch('inline-predict.js');
  assert.equal(app.scheduled.length, 1);
  app.watch('unrelated-file.txt');
  assert.equal(app.scheduled.length, 1);
});

test('cached page metadata tracks the current predictor version', () => {
  const app = fixture();
  const initial = app.refresh(false);
  assert.match(app.page().body.toString(), new RegExp('wt-ver" content="' + initial));
  app.setPredictor('changed cached asset');
  const next = app.refresh(true);
  assert.notEqual(next, initial);
  assert.match(app.page().body.toString(), new RegExp('wt-ver" content="' + next));
});

test('ttyd injects a predictor URL whose version is its actual content hash', () => {
  const app = fixture();
  const hash = value => crypto.createHash('sha1').update(value).digest('hex').slice(0, 12);
  const first = app.tty();
  assert.equal(first.status, 200);
  assert.ok(first.body.includes('/inline-predict.js?v=' + hash('first predictor contents')));
  app.setPredictor('updated iframe asset');
  const next = app.tty();
  assert.ok(next.body.includes('/inline-predict.js?v=' + hash('updated iframe asset')));
});
