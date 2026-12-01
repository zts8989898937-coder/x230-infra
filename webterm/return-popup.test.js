'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const html = readFileSync(__dirname + '/index.html', 'utf8');

function sourceBetween(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return html.slice(from, to);
}

function classes(...names) {
  const present = new Set(names);
  return {
    add: name => present.add(name),
    remove: name => present.delete(name),
    contains: name => present.has(name),
  };
}

function foldFixture(fetch) {
  const agent = { dataset: { sess: 'agent' }, classList: classes('on'), isConnected: true };
  const opened = [];
  const context = vm.createContext({
    fetch, AbortSignal, HIST_OPEN_KEY: 'open', HIST_DISMISSED_KEY: 'dismissed',
    readSessSet: () => new Set(),
    isWebtermPaused: () => false, isOpenHistOverlay: () => false,
    paneHistState: new WeakMap(), paneEls: new Map([[1, agent]]),
    openHistoryOverlay: (pane, record, reason) => opened.push([pane.dataset.sess, record, reason]),
  });
  vm.runInContext(sourceBetween('const AUTO_FOLD_AGENTS', 'function suspendWebterm'), context);
  return { agent, opened, check: context.checkAutoFoldNow, poll: context.pollActiveAgentFold };
}

test('a history probe cannot auto-fold a non-agent pane showing an old banner', async () => {
  const { agent, opened, check } = foldFixture(async () => ({
    ok: true, json: async () => ({ cmd: 'less', runningAgent: '', agent: 'agy' }),
  }));
  await check(agent);
  assert.deepEqual(opened, []);
});

test('both late auto-fold responses respect a newly selected terminal view', async () => {
  const pending = new Map();
  const { agent, opened, check, poll } = foldFixture(url => new Promise(resolve => pending.set(url, resolve)));
  const probe = check(agent);
  const sessionList = poll();
  agent.dataset.historyView = 'terminal';
  pending.get('/history?s=agent&probe=1')({ ok: true, json: async () => ({ cmd: 'agy' }) });
  pending.get('/session-cmds')({ ok: true, json: async () => ({ agents: { agent: 'agy' } }) });
  await Promise.all([probe, sessionList]);
  assert.deepEqual(opened, []);

  agent.dataset.historyView = 'fold';
  await check(agent);
  assert.deepEqual(opened, [['agent', false, 'restore']]);
});

test('an in-flight screen capture from before a tab switch or suspension is discarded', async () => {
  const paneEl = { classList: classes('on') };
  const st = { sess: 'agent', root: { classList: classes() } };
  let complete;
  const context = vm.createContext({
    paneEl, st, AbortSignal, isWebtermPaused: () => false, isOpenHistOverlay: () => true,
    fetch(url) {
      assert.equal(url, '/screen?s=agent');
      return new Promise(resolve => { complete = resolve; });
    },
  });
  const readScreen = vm.runInContext(
    sourceBetween('  const readScreen =', '  const queuedActions =') +
    sourceBetween('function invalidateHistScreen', 'async function refreshHistPane') + '\nreadScreen',
    context,
  );
  const pending = readScreen();
  context.invalidateHistScreen(st);
  complete({ ok: true, json: () => assert.fail('a capture from before suspension is stale') });
  assert.equal(await pending, null);
  assert.equal(st.root.classList.contains('hist-screen-stale'), true);

  const current = { revision: 3, text: 'current terminal' };
  const afterReturn = readScreen();
  complete({ ok: true, json: async () => current });
  assert.equal(await afterReturn, current);
});

test('a cancelled picker survives partial return captures and reopens after leaving the picker', () => {
  const menu = { title: 'Conversations', kind: 'conversations', query: 'search' };
  const panel = { hidden: true };
  const root = { classList: classes() };
  const st = {
    data: {},
    dismissedMenu: { heading: menu.title, kind: menu.kind, closeKey: '\x1b', missing: 0 },
    renderNativeMenu(nativeMenu) {
      this.nativeMenu = nativeMenu;
      panel.hidden = !nativeMenu;
    },
  };
  vm.runInNewContext(sourceBetween('  st.syncScreenMenu =', '  st.refreshLive ='), { st, root, panel });
  st.syncScreenMenu({ revision: 5, text: 'Conversations', nativeMenu: menu });
  root.classList.add('hist-screen-stale');
  st.syncScreenMenu({ revision: 4, text: 'Conversations', nativeMenu: menu });
  assert.equal(root.classList.contains('hist-screen-stale'), true);
  st.syncScreenMenu({ revision: 6, text: '' });
  st.syncScreenMenu({ revision: 7, text: 'redrawing' });
  st.syncScreenMenu({ revision: 8, text: 'Conversations', nativeMenu: { ...menu, query: '' } });
  assert.equal(st.data.menuActive, 'Conversations');
  assert.equal(panel.hidden, true);

  st.syncScreenMenu({ revision: 9, text: '> ' });
  st.syncScreenMenu({ revision: 10, text: '> ' });
  st.syncScreenMenu({ revision: 11, text: 'Conversations', nativeMenu: menu });
  assert.equal(panel.hidden, false);
});
