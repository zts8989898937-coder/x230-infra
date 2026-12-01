'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {attach, PredictionCore, cellWidth, patchXtermInput} = require('./inline-predict');

function fixture({socketName = '__wtSocket', prompt = 'zts $ ', footer = '', header, open = true, browser = false} = {}) {
  const intervals = [], timeouts = new Map(), sent = [];
  let nextTimer = 0;
  class Element {
    constructor() { this.style = {display: 'none'}; this.value = ''; this.listeners = new Map(); this.children = [];
      this.classList = {toggle() {}, add() {}, remove() {}}; }
    addEventListener(n, fn) { this.listeners.set(n, fn); }
    removeEventListener(n) { this.listeners.delete(n); }
    appendChild(e) { this.children.push(e); }
    setAttribute() {}
    getBoundingClientRect() { return {width: 800, height: 480}; }
    focus() { doc.activeElement = this; }
    remove() {}
  }
  const doc = {head: new Element(), hidden: false, createElement: () => new Element()};
  const host = new Element(), helper = new Element();
  doc.activeElement = helper;
  host.querySelector = s => s === '.xterm-helper-textarea' ? helper : null;
  const lines = [prompt, ...Array(22).fill(''), footer];
  if (header) lines[0] = header;
  const buffer = {baseY: 0, viewportY: 0, cursorY: 0, cursorX: prompt.length,
    getLine: row => ({translateToString: () => lines[row] || '', getCell: i => ({
      getWidth: () => 1, getChars: () => (lines[row] || '')[i] || '',
    })})};
  const term = {element: host, cols: 80, rows: 24, buffer: {active: buffer}, options: {},
    input: s => sent.push(s), paste: s => sent.push('paste:' + s), hasSelection: () => false};
  const win = Object.assign(new Element(), {term, document: doc, WebSocket: {OPEN: 1},
    [socketName]: {readyState: open ? 1 : 3},
    setInterval: fn => {intervals.push(fn); return intervals.length;}, clearInterval() {},
    setTimeout: fn => {timeouts.set(++nextTimer, fn); return nextTimer;}, clearTimeout: id => timeouts.delete(id),
    requestAnimationFrame: fn => fn(), getComputedStyle: () => ({fontFamily: 'monospace', color: 'white'}),
  });
  if (browser) {
    runInNewContext(readFileSync(require.resolve('./inline-predict'), 'utf8'), {window: win});
  }
  const api = browser ? null : attach(win);
  const tick = () => intervals.forEach(fn => fn());
  const editor = host.children[0];
  const key = (value, extra = {}) => editor.listeners.get('keydown')({key: value, preventDefault() {}, stopPropagation() {}, ...extra});
  return {api, win, doc, host, helper, editor, tick, key, sent, timeouts, buffer, lines};
}

test('loading the ttyd iframe asset leaves shell input and completion with xterm', () => {
  const f = fixture({browser: true});
  f.tick();
  f.tick();
  assert.equal(f.doc.activeElement, f.helper);
  assert.equal(f.host.children.length, 0);
});

test('local editor recognizes the socket actually published by the webterm proxy', () => {
  const f = fixture(); f.tick();
  assert.equal(f.api.pausedReason, '');
  assert.equal(f.editor.style.display, 'block');
  assert.equal(f.doc.activeElement, f.editor);
  f.api.dispose();
});

test('legacy socket alias remains usable and disconnected terminals stay raw', () => {
  const old = fixture({socketName: '__wtTerminalSocket'}); old.tick();
  assert.equal(old.api.pausedReason, ''); old.api.dispose();
  const closed = fixture({open: false}); closed.tick();
  assert.equal(closed.api.pausedReason, '连接未就绪'); closed.api.dispose();
});

test('password prompts and tmux copy-mode never accept local drafts', () => {
  for (const opts of [{prompt: 'Password: '}, {prompt: 'zts $ ', footer: '(jump forward)'},
    {prompt: 'zts $ ', footer: '[0/0]'}, {header: 'zts $                 [0/0]'}]) {
    const f = fixture(opts); f.tick();
    assert.notEqual(f.api.pausedReason, '');
    assert.notEqual(f.api.pausedReason, '连接未就绪');
    assert.equal(f.editor.style.display, 'none');
    f.api.dispose();
  }
});

test('local draft is pasted once and Enter sent once after the confirmation timeout', () => {
  const f = fixture(); f.tick(); assert.equal(f.editor.style.display, 'block');
  f.editor.value = 'echo 你好'; f.key('Enter');
  assert.deepEqual(f.sent, ['paste:echo 你好']);
  for (const fn of [...f.timeouts.values()]) fn();
  assert.deepEqual(f.sent, ['paste:echo 你好', '\r']);
  assert.equal(f.editor.value, ''); f.api.dispose();
});

test('Escape returns to the helper without forwarding tmux jump keys', () => {
  const f = fixture(); f.tick(); assert.equal(f.editor.style.display, 'block'); f.key('Escape');
  assert.equal(f.editor.style.display, 'none');
  assert.equal(f.doc.activeElement, f.helper);
  assert.deepEqual(f.sent, []); f.api.dispose();
});

test('entering copy-mode hides the editor, preserves draft and returns keyboard to tmux', () => {
  const f = fixture(); f.tick(); f.editor.value = 'saved draft';
  f.lines[23] = '(jump forward)'; f.tick();
  assert.equal(f.api.pausedReason, 'tmux 复制模式');
  assert.equal(f.editor.style.display, 'none');
  assert.equal(f.doc.activeElement, f.helper);
  assert.equal(f.editor.value, 'saved draft');
  assert.equal(f.api.handleRawKey('\r'), false);
  f.lines[23] = ''; f.tick();
  assert.equal(f.editor.style.display, 'block');
  assert.equal(f.api.pendingText, 'saved draft'); f.api.dispose();
});

test('disconnection hides an active local editor before it can retain hidden keyboard focus', () => {
  const f = fixture(); f.tick(); f.editor.value = 'draft';
  f.win.__wtSocket.readyState = 3; f.tick();
  assert.equal(f.editor.style.display, 'none');
  assert.equal(f.doc.activeElement, f.helper);
  assert.equal(f.editor.value, ''); f.api.dispose();
});

test('uploaded paths insert at the local selection and never reach remote before Enter', () => {
  const f = fixture(); f.tick(); f.editor.value = 'cat old';
  f.editor.selectionStart = 4; f.editor.selectionEnd = 7;
  assert.equal(f.api.insertText('/tmp/image.png'), true);
  assert.equal(f.api.pendingText, 'cat /tmp/image.png');
  assert.deepEqual(f.sent, []);
  assert.equal(f.api.handleRawKey('\x03'), true);
  assert.equal(f.api.pendingText, '');
  assert.deepEqual(f.sent, []); f.api.dispose();
});

test('mobile raw-key API submits the visible local draft instead of an empty remote prompt', () => {
  const f = fixture(); f.tick(); f.editor.value = 'echo mobile';
  assert.equal(typeof f.api.handleRawKey, 'function');
  assert.equal(f.api.handleRawKey('\r'), true);
  assert.deepEqual(f.sent, ['paste:echo mobile']); f.api.dispose();
});

test('prediction core confirms echoes and expires safely', () => {
  const core = new PredictionCore({timeoutMs: 50});
  const s = {row: 0, x: 2, cols: 10, cells: Array(10).fill(' '), dims: []};
  core.input('a', s, 0); assert.equal(core.pendingText, 'a');
  const echoed = {...s, x: 3, cells: [...s.cells]}; echoed.cells[2] = 'a';
  assert.equal(core.confirm(echoed), 'confirmed'); assert.equal(core.view(), null);
  core.input('b', echoed, 100); core.expire(151); assert.equal(core.view(), null);
  assert.equal(cellWidth('中'), 2);
});

test('patchXtermInput deduplicates IME keydown(229)+insertText, trailing composition input, and prevents pinyin leak', () => {
  const sent = [];
  const timers = [];
  const listeners = new Map();
  let clock = 1000;
  const ta = {
    value: '',
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    emit(name, ev) {
      for (const fn of (listeners.get(name) || [])) fn(ev);
    }
  };
  const coreService = { triggerDataEvent(data) { sent.push(data); } };
  const ch = {
    _textarea: ta,
    _compositionView: { classList: { add() {}, remove() {} }, textContent: '' },
    _coreService: coreService,
    _isComposing: false,
    _isSendingComposition: false,
    _compositionPosition: { start: 0, end: 0 },
    _dataAlreadySent: '',
    compositionstart() {
      this._isComposing = true;
      this._compositionPosition.start = this._textarea.value.length;
      this._dataAlreadySent = '';
    },
    compositionend() { this._finalizeComposition(true); },
    keydown() { return true; },
    _finalizeComposition() {},
    _handleAnyTextareaChanges() {}
  };
  const core = {
    textarea: ta,
    coreService,
    _compositionHelper: ch,
    _keyPressHandled: false,
    _keyDownSeen: false,
    optionsService: { rawOptions: { screenReaderMode: false } },
    cancel() {},
    _keyPress(e) {
      this._keyPressHandled = true;
      coreService.triggerDataEvent(String.fromCharCode(e.charCode), true);
      return true;
    },
    _inputEvent(e) {
      if (e.data && e.inputType === 'insertText' && (!e.composed || !this._keyDownSeen)) {
        if (this._keyPressHandled) return false;
        coreService.triggerDataEvent(e.data, true);
        return true;
      }
      return false;
    }
  };
  const win = {
    performance: { now: () => clock },
    setTimeout(fn) { timers.push(fn); return timers.length; }
  };
  const flushTimers = () => { while (timers.length) timers.shift()(); };

  assert.equal(patchXtermInput(win, { _core: core }), true);

  // 1. IME-active English: keydown(229) + insertText("x") must send once
  ch.keydown({ keyCode: 229, key: 'Process' });
  ta.value = 'x';
  core._inputEvent({ data: 'x', inputType: 'insertText', composed: false, isComposing: false });
  flushTimers();
  assert.deepEqual(sent, ['x']);
  assert.equal(ta.value, '');

  // 2. Pinyin commit + Space with isComposing:true + trailing insertText must send hanzi once (no pinyin leak)
  sent.length = 0;
  ch.compositionstart();
  ta.value = 'ni';
  ch._compositionPosition.end = 2;
  assert.equal(ch.keydown({ keyCode: 32, key: ' ', isComposing: true }), false);
  ta.value = '你';
  ta.emit('compositionend', { data: '你' });
  ch.compositionend();
  core._inputEvent({ data: '你', inputType: 'insertText', composed: false, isComposing: false });
  flushTimers();
  clock += 10;
  core._inputEvent({ data: '你', inputType: 'insertText', composed: false, isComposing: false });
  assert.deepEqual(sent, ['你']);
  assert.equal(ta.value, '');

  // 3. Legitimate repeated ASCII via keypress prevents default & preserves repeats
  sent.length = 0;
  let prevented = 0;
  core._keyPress({ charCode: 97, preventDefault() { prevented++; } });
  core._keyPress({ charCode: 97, preventDefault() { prevented++; } });
  assert.deepEqual(sent, ['a', 'a']);
  assert.equal(prevented, 2);
});
