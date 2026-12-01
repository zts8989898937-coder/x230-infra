'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const html = readFileSync(__dirname + '/index.html', 'utf8');

function fixture() {
  function target() {
    const handlers = new Map(), classes = new Set();
    return {
      handlers, classes,
      classList: { add: s => classes.add(s), remove: s => classes.delete(s) },
      addEventListener: (s, fn) => handlers.set(s, fn),
      removeEventListener: s => handlers.delete(s)
    };
  }
  const leaf = n => ({ type: 'leaf', id: 'p' + n, sess: 'session-' + n });
  const active = { root: { type: 'split', ratio: .45, a: leaf(1),
    b: { type: 'split', ratio: .6, a: leaf(2), b: leaf(3) } } };
  const leaves = node => node.type === 'leaf' ? [node] : [...leaves(node.a), ...leaves(node.b)];
  const panes = new Map([1, 2, 3].map(n => ['p' + n, Object.assign(target(), {
    dataset: { paneId: 'p' + n }, iframe: {}, draft: 'draft-' + n,
    getBoundingClientRect: () => ({ left: (n - 1) * 100, right: n * 100, top: 0, bottom: 100 })
  })]));
  let captured = false;
  const grip = Object.assign(target(), {
    setPointerCapture() { captured = true; }, hasPointerCapture: () => captured,
    releasePointerCapture() { captured = false; }
  });
  const calls = [];
  const context = vm.createContext({
    active, paneEls: panes, listLeaves: leaves,
    findLeaf: (root, id) => leaves(root).find(l => l.id === id),
    applyLayout: () => calls.push('layout'), setPaneFocus: id => calls.push(id),
    saveState: () => calls.push('save'), toast() {},
    window: target(), document: { body: target() }
  });
  vm.runInContext(html.slice(html.indexOf('function swapPanePositions('), html.indexOf('function togglePaneMaximize(')), context);
  const pointer = (x, extra = {}) => ({ button: 0, pointerId: 7, clientX: x, clientY: 50, preventDefault() {}, ...extra });
  return { context, panes, grip, calls, leaves, active, pointer,
    start: () => context.startPaneMove(pointer(50), panes.get('p1'), grip),
    move: x => grip.handlers.get('pointermove')(pointer(x)),
    end: x => grip.handlers.get('pointerup')(pointer(x)) };
}

test('nested pane drag swaps sessions while retaining DOM, draft, ratios and persistence', () => {
  const f = fixture(), original = f.panes.get('p1'), frame = original.iframe;
  f.start(); f.move(250);
  assert.equal(f.panes.get('p3').classes.has('swap-target'), true);
  f.end(250);
  assert.deepEqual(f.leaves(f.active.root).map(l => l.id), ['p3', 'p2', 'p1']);
  assert.equal(f.panes.get('p1'), original);
  assert.equal(original.iframe, frame);
  assert.equal(original.draft, 'draft-1');
  assert.deepEqual([f.active.root.ratio, f.active.root.b.ratio], [.45, .6]);
  assert.deepEqual(f.calls, ['layout', 'p1', 'save']);
  assert.equal(f.grip.handlers.size, 0);
  assert.equal(f.panes.get('p3').classes.has('swap-target'), false);
});

for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'outside', 'other-tab']) {
  test('pane drag cancels safely: ' + cancel, () => {
    const f = fixture(); f.start(); f.move(250);
    if (cancel === 'Escape') f.context.window.handlers.get('keydown')({ key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
    else if (cancel === 'blur') f.context.window.handlers.get('blur')({});
    else if (cancel === 'outside') f.end(400);
    else if (cancel === 'other-tab') { f.context.active = {}; f.end(250); }
    else f.grip.handlers.get(cancel)(f.pointer(250));
    assert.deepEqual(f.leaves(f.active.root).map(l => l.id), ['p1', 'p2', 'p3']);
    assert.deepEqual(f.calls, []);
    assert.equal(f.grip.handlers.size, 0);
    for (const pane of f.panes.values()) assert.equal(pane.classes.size, 0);
  });
}
