'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const {homedir} = require('node:os');
const server = fs.readFileSync(__dirname + '/server.js', 'utf8');
const setup = server.slice(server.indexOf('const TTY_THEME_STYLE'), server.indexOf('\nrefreshIndexVer(false)'));
const snippet = vm.runInNewContext(setup + '\nTTY_PATCH_SNIPPET');

function patchedWindow() {
  const listeners = new Map();
  class Target { addEventListener(name, fn) { listeners.set(name, fn); } }
  class Socket extends Target { static OPEN = 1; constructor() { super(); this.readyState = 1; } send() {} }
  const window = new Target();
  window.WebSocket = Socket;
  window.innerWidth = 1440; window.innerHeight = 900;
  const copied = [];
  const document = Object.assign(new Target(), {
    hidden: false, body: {appendChild() {}, removeChild() {}},
    createElement: () => ({style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {}}),
    execCommand: () => true,
  });
  const context = {window, document, EventTarget: Target, navigator: {clipboard: {writeText: s => {copied.push(s); return Promise.resolve();}}},
    location: {reload() {}}, setInterval() {return 1;}, clearInterval() {}, setTimeout() {return 2;}, TextDecoder};
  for (const m of snippet.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInNewContext(m[1], context);
  return {window, copied};
}

test('the actual injected ttyd scripts compile and publish the socket used by the parent', () => {
  const {window} = patchedWindow();
  const ws = new window.WebSocket('ws://example.test');
  assert.equal(window.__wtSocket, ws);
});

test('injected copy cleanup trims spaces and tabs without corrupting letters or newlines', () => {
  const {window, copied} = patchedWindow();
  window.__wtCopyText('cat  \r\nnext\t ', true);
  assert.deepEqual(copied, ['cat\r\nnext']);
});

test('new browser sessions explicitly start in HOME even when ttyd runs from /', () => {
  const source = fs.readFileSync(__dirname + '/ttyd-session.sh', 'utf8');
  // Replace only the final executable with a recording shell function; never contact tmux.
  const record = 'tmux() { printf "%s\\0" "$@"; }\n' + source.replace('exec tmux ', 'tmux ');
  const run = spawnSync('/bin/bash', ['-c', record, 'test-shell', 'fresh-test'], {cwd: '/', encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const args = run.stdout.split('\0');
  const c = args.indexOf('-c');
  assert.ok(c >= 0, 'new-session has no explicit start directory');
  assert.equal(args[c + 1], homedir());
  assert.ok(args.includes('-A'), 'reconnect must preserve the existing session');
});

test('session launcher rejects invalid arguments before contacting tmux', () => {
  for (const args of [['bad/session'], ['ok', 'extra'], ['']]) {
    // An explicit empty argument is intentionally the existing main-session default.
    if (!args[0]) continue;
    const run = spawnSync('/bin/bash', [__dirname + '/ttyd-session.sh', ...args]);
    assert.equal(run.status, 2);
  }
});

test('tmux mouse scrolling cannot enter copy-mode and Escape cancels both copy key tables', () => {
  const conf = fs.readFileSync(__dirname + '/tmux.conf', 'utf8');
  for (const key of ['WheelUpPane', 'WheelDownPane', 'MouseDrag1Pane']) {
    assert.match(conf, new RegExp('bind(?:-key)? -T root ' + key + ' .*mouse_any_flag.*send-keys -M'));
  }
  for (const table of ['copy-mode', 'copy-mode-vi']) {
    assert.ok(conf.includes('bind-key -T ' + table + ' Escape send-keys -X cancel'));
  }
});

test('the send handler gives tmux named navigation keys and preserves literal input', () => {
  const { EventEmitter } = require('node:events');
  const calls = [];
  const context = vm.createContext({
    Buffer, validSession: s => s === 'fixture', sessionWatchers: new Map(), sendJson: assert.fail,
    execFile(file, args, options, callback) { calls.push([file, ...args]); callback(null); },
  });
  const handlerSource = server.slice(server.indexOf('const terminalSendQueues'), server.indexOf('const sessionBannerCache'));
  const send = vm.runInContext(handlerSource + '\nhandleSend', context);
  for (const [raw, expected] of [
    ['\x1b[A\x1bOB\x1b[5~\x1b[6~', ['Up', 'Down', 'PageUp', 'PageDown']],
    ['\x1bOD\x1b[C', ['Left', 'Right']],
    ['\r', ['Enter']],
    ['\x1b', ['Escape']],
    ['\t', ['Tab']],
    ['\x7f', ['BSpace']],
    ['A', ['-H', '41']],
    ['\x1bm', ['-H', '1b', '6d']],
    ['\x7f猫', ['-H', '7f', 'e7', '8c', 'ab']]
  ]) {
    const req = Object.assign(new EventEmitter(), { headers: { 'content-type': 'application/json' } });
    const res = { writeHead: status => assert.equal(status, 200), end: body => assert.equal(JSON.parse(body).ok, true) };
    send(req, res);
    req.emit('data', Buffer.from(JSON.stringify({ s: 'fixture', raw })));
    req.emit('end');
    assert.deepEqual(calls.pop(), ['/usr/bin/tmux', '-L', 'wt', 'send-keys', '-t', '=wt-fixture:', ...expected]);
  }
});

test('the screen handler exposes the selected Conversations row from the current capture', () => {
  const parser = require('./history-parser');
  let command = 'agy';
  const context = vm.createContext({
    URL, ...parser, validSession: s => s === 'fixture', nextCaptureRevision: () => 5,
    detectActiveAgent: cmd => cmd === 'agy' ? 'agy' : '',
    sendJson(res, status, body) { res.status = status; res.body = body; },
    execFile(file, args, options, callback) {
      assert.ok(args.includes('capture-pane'));
      assert.ok(!args.includes('-S'), 'screen must use only the current viewport');
      callback(null, [
        '__WT_META__\t' + command + '\t' + (command === 'agy' ? 'Antigravity CLI' : 'terminal'),
        'Antigravity CLI', '  CLI   Other   (tab to cycle)', '', 'Conversations',
        'Type to search conversations...', '  First    10 steps', '> Second    25 steps', ''
      ].join('\n'));
    },
  });
  const screenSource = server.slice(server.indexOf('function handleScreen('), server.indexOf('const TMUX_RAW_KEYS'));
  const handleScreen = vm.runInContext(screenSource + '\nhandleScreen', context);
  const res = {};
  handleScreen({ url: '/screen?s=fixture' }, res);
  assert.equal(res.status, 200);
  assert.equal(res.body.revision, 5);
  assert.equal(res.body.menuActive, 'Conversations');
  assert.equal(res.body.nativeMenu.selected, 1);
  assert.equal(res.body.nativeMenu.options[1].label, 'Second');

  command = 'less';
  handleScreen({ url: '/screen?s=fixture' }, res);
  assert.equal(res.body.menuActive, '');
  assert.equal(res.body.nativeMenu, null);
});
