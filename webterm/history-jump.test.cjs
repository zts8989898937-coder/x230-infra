const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');

test('a late snapshot and an unchanged reconnect cannot replace a newer queued revision', () => {
  const st = { lastSig: 'new' };
  const source = html.slice(html.indexOf('function acceptHistSnapshot('), html.indexOf('function closeHistStream('));
  assert.ok(source.startsWith('function acceptHistSnapshot('), 'snapshot arbitration is missing');
  const accept = vm.runInNewContext(source + '\nacceptHistSnapshot');
  assert.equal(accept(st, { revision: 6, digest: 'new' }), true);
  assert.equal(accept(st, { revision: 4, digest: 'old' }), false);
  assert.equal(accept(st, { revision: 8, digest: 'new' }), true);
  assert.equal(accept(st, { revision: 7, digest: 'old' }), false);
});

test('scroll restoration uses the current clamped position when details shrink', () => {
  const source = html.slice(html.indexOf('function histDistanceFromBottom('), html.indexOf('function patchReplyHost('));
  const preserve = vm.runInNewContext(source + '\npreserveHistScrollAround', {
    paneHistState: { get: () => st }, renderHistList() {}
  });
  let top = 290, height = 400, anchorPosition = 300;
  const listEl = {
    clientHeight: 100, get scrollHeight() { return height; },
    get scrollTop() { return top; }, set scrollTop(value) { top = Math.min(height - 100, Math.max(0, value)); },
    getBoundingClientRect() { return { top: 0 }; }
  };
  const st = { listEl, stickToBottom: false, jumpEl: {} };
  const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: anchorPosition - top }) };
  preserve({}, () => {
    anchorPosition = 120;
    height = 260;
    top = 160; // the browser clamps before the render returns
  }, anchor);
  assert.equal(top, 110);
  assert.equal(st.stickToBottom, false);
});

test('every client sees a fresh full frame before deltas, even with an existing watcher', async t => {
  const { EventEmitter } = require('node:events');
  const crypto = require('node:crypto');
  const server = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const digest = server.slice(server.indexOf('function stableHistoryDigest'), server.indexOf('function handleHistory('));
  const watcher = server.slice(server.indexOf('const sessionWatchers'), server.indexOf('function readStr'));
  const captures = [];
  const connect = vm.runInNewContext(digest + watcher + '\nhandleHistoryStream', {
    URL, crypto, validSession: () => true, setInterval, clearInterval, setTimeout, clearTimeout,
    captureSessionHistory: (_sess, done) => captures.push(done)
  });
  const req = { url: '/?s=fixture&delta=1', headers: {} };
  function client() {
    const frames = [];
    const response = Object.assign(new EventEmitter(), {
      writeHead() {}, write(chunk) { if (chunk.startsWith('event: hist')) frames.push(chunk); }
    });
    t.after(() => response.emit('close'));
    connect(req, response);
    return frames;
  }
  const one = client();
  const snapshot = { revision: 2, turns: [{ reply: 'same' }] };
  captures.shift()(null, { ...snapshot });
  assert.equal(one.length, 1);
  const two = client();
  assert.equal(two.length, 0, 'joining client received the cached old snapshot');
  captures.shift()(null, { ...snapshot, revision: 3 });
  assert.equal(one.length, 1);
  assert.equal(two.length, 1);
  assert.match(two[0], /^event: hist\n/);
  assert.match(two[0], /"revision":3/);
});

test('history ignores capture-only churn but detects earlier edits and pane replacement', () => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const code = source.slice(source.indexOf('function stableHistoryDigest'), source.indexOf('function handleHistory('));
  const digest = vm.runInNewContext(code + '\nstableHistoryDigest', { crypto: require('node:crypto') });
  const original = { revision: 1, paneIdentity: '%1:100', totalLines: 6, preamble: 'capture', turns: [
    { id:'first', reply:'AAA' }, { id:'last', reply:'BBB' }
  ] };
  assert.equal(digest(original), digest({ ...original, revision:2, totalLines:9, preamble:'new capture' }));
  assert.notEqual(digest(original), digest({ ...original, paneIdentity:'%2:200' }));
  assert.notEqual(digest(original), digest({ ...original, turns:[{ id:'first', reply:'CCC' }, original.turns[1]] }));
});

test('viewport-induced clamping keeps paused reading intent', () => {
  const source = html.slice(html.indexOf('function histDistanceFromBottom('), html.indexOf('function patchReplyHost('));
  const { recordHistUserScroll, restoreHistScroll } = vm.runInNewContext(source + '\n({recordHistUserScroll, restoreHistScroll})');
  const st = {
    listEl: { clientHeight: 350, scrollHeight: 500, scrollTop: 150, getBoundingClientRect: () => ({top:0}) },
    jumpEl: {},
    scrollView: { top: 230 }, searchEl: { value: '' }, stickToBottom: false, followLatest: true
  };
  restoreHistScroll(st, st.scrollView);
  recordHistUserScroll(st);
  assert.equal(st.stickToBottom, false);
  assert.equal(st.scrollView.top, 230);
  st.listEl.clientHeight = 250;
  restoreHistScroll(st, st.scrollView);
  assert.equal(st.listEl.scrollTop, 230);
});

test('a paused reader keeps their selected round even when it expires from the terminal capture', () => {
  const selected = { id:'first', prompt:'earlier question', reply:'rest of answer' };
  const st = {
    data: { turns:[selected], paneIdentity:'same', historySource:'terminal' },
    scrollView: { top:129 }, searchEl: { value:'' }, followLatest: true, stickToBottom: false,
    selectedKey: selected.id, selectedTurn: selected, seenTurnLines: new Map([[selected.id, 150]]),
    openLongTurns: new Set([selected.id])
  };
  const code = html.slice(html.indexOf('function applyHistData('), html.indexOf('function isOpenHistOverlay('));
  const apply = vm.runInNewContext(code + '\napplyHistData', {
    ensureHistOverlay: () => st, histSignature: data => data.digest, histContentSignature: data => JSON.stringify(data.turns), isSelectingInList: () => false,
    recordHistUserScroll() {}, renderHistList() {}, restoreHistScroll() {}, turnStateKey: turn => turn.id
  });
  apply({}, {...st.data, digest:'new', turns:[{ id:'second', prompt:'later question' }]});
  assert.equal(st.followLatest, false);
  assert.equal(st.selectedTurn, selected);
  assert.equal(st.scrollView.top, 129);
  assert.ok(st.openLongTurns.has(selected.id));
});

test('terminal scrollback renumbering preserves the visible turn IDs', () => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const code = source.slice(source.indexOf('function reconcileTerminalTurns('), source.indexOf('const META_PREFIX'));
  const identify = vm.runInNewContext(code + '\nreconcileTerminalTurns');
  const state = { turnSeq: 0, firstRevision: 1 };
  const snapshot = (...prompts) => prompts.map((prompt, i) => ({ index: i + 1, kind: 'codex', prompt }));
  const before = identify(state, snapshot('expired', '下一轮', '最新一轮'));
  const after = identify(state, snapshot('下\n一轮', '最新一轮', '刚发送的提示词'));
  assert.equal(after[0].id, before[1].id);
  assert.equal(after[1].id, before[2].id);
  assert.equal(after[0].index, 1);
  assert.notEqual(after[2].id, before[2].id);
  assert.equal(identify(state, snapshot(), 'Codex menu'), after);
});

test('identical terminal prompts retain the ID of the surviving answer after scrollback rolls off', () => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const code = source.slice(source.indexOf('function reconcileTerminalTurns('), source.indexOf('const META_PREFIX'));
  const identify = vm.runInNewContext(code + '\nreconcileTerminalTurns');
  const state = { turnSeq: 0, firstRevision: 1 };
  const turn = reply => ({ kind: 'codex', prompt: '继续', reply });
  const before = identify(state, [turn('第一份回答'), turn('第二份回答')]);
  const after = identify(state, [turn('第二份回答')]);
  assert.equal(after[0].id, before[1].id);
});
