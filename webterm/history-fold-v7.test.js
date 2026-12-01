const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
function section(start, end) {
  return html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start) + start.length));
}

test('reply footer protects fences and preserves ANSI only where visible lines align', () => {
  const source = section('function splitReplyFooter(', 'function syncHistTurnReply(');
  const split = vm.runInNewContext(source + '\nsplitReplyFooter');
  const body = ['正文', '````text', '```', '✻ Brewed for 10s', 'Haiku 4.5 | ctx 12%', '````'].join('\n');
  const footer = ['✻ Crunched for 9s', '⏵⏵ accept edits on', 'Opus 4.6 | ctx 15%', '✻ Cogitated for 6s',
    '✶ Worked for 9s', '* Cooked for 2s', '✢ Churned for 3s', 'Haiku 4.5', 'Sonnet 4.5'].join('\n');
  const reply = body + '\n──────\n' + footer + '\n❯\n';
  const coloredBody = '\x1b[31m' + body.replace('\n', '\x1b[0m\n');
  const aligned = split(reply, coloredBody + '\n\x1b[2m✻ Crunched for 9s\x1b[0m');
  assert.equal(aligned.body, body);
  assert.equal(aligned.footer, footer);
  assert.equal(aligned.bodyAnsi, coloredBody);
  assert.equal(split(reply, '\x1b[31munrelated\x1b[0m\n' + coloredBody).bodyAnsi, '');

  const unclosed = '~~~\n✶ Worked for 9s\nOpus 4.6 | ctx 15%\n';
  assert.equal(split(unclosed, '').body, unclosed);
  assert.equal(split(unclosed, '').footer, '');
  assert.equal(split('Opus 4 is a model', '').body, 'Opus 4 is a model');
  assert.equal(split('Worked for 3 clients.', '').body, 'Worked for 3 clients.');
  assert.equal(split('正文\n✻ Brewed for 2m 10s', '').footer, '✻ Brewed for 2m 10s');
});

test('the same reply host survives footer append, replacement and removal', () => {
  const source = section('function splitReplyFooter(', 'function renderHistList(');
  const children = [];
  const makeNode = () => ({
    remove() { children.splice(children.indexOf(this), 1); }
  });
  const copyRowEl = makeNode();
  children.push(copyRowEl);
  const dom = { activeKey:'current', copyRowEl, blocks:[], turnWrapEl:{
    insertBefore(node, before) { children.splice(children.indexOf(before), 0, node); }
  }};
  const sync = vm.runInNewContext(source + '\nsyncHistTurnReply', {
    document:{createElement:makeNode},
    patchReplyHost(host, turn) {
      host.textContent = turn.reply;
      return [host];
    }
  });
  const update = reply => sync({}, dom, {reply}, {});
  update('正文');
  const host = dom.replyHostEl;
  update('正文\n✻ Brewed for 1s');
  const footer = dom.footerEl;
  assert.equal(footer.className, 'hist-turn-footer');
  assert.deepEqual(children, [host, footer, copyRowEl]);
  update('正文改动\n✻ Churned for 2s');
  assert.equal(dom.footerEl, footer);
  assert.equal(footer.textContent, '✻ Churned for 2s');
  assert.equal(host.textContent, '正文改动');
  update('正文改动');
  assert.deepEqual(children, [host, copyRowEl]);
  update('');
  assert.deepEqual(children, [copyRowEl]);
  assert.equal(copyRowEl.hidden, true);
});

test('Enter in the menu dialog selects the focused option before confirming it', () => {
  const source = section("dialog.addEventListener('keydown', e => {", 'const content = nativeElement');
  let keydown;
  const actions = [];
  const st = { nativeMenu:{selected:0} };
  vm.runInNewContext(source, {
    st, search: null, dialog:{addEventListener: (_event, fn) => { keydown = fn; }},
    queueKey: (...args) => actions.push(args)
  });
  const enter = (nativeOption, repeat = false) => keydown({
    key:'Enter', repeat,
    target:{dataset:{}, closest: () => nativeOption === undefined ? null : {dataset:{nativeOption}}},
    preventDefault() {}, stopImmediatePropagation() {}
  });
  enter('1');
  assert.deepEqual(actions.shift(), ['select', '', 1]);
  enter('1', true);
  assert.deepEqual(actions, []);
  st.nativeMenu.selected = 1;
  enter('1');
  assert.equal(actions.shift()[0], 'confirm');
  enter();
  assert.equal(actions.shift()[0], 'confirm');
});

test('snapshot caps UTF-8 size and retains recent ANSI first', () => {
  const source = section('const HIST_SNAPSHOT_LIMIT', 'function applyHistData(');
  const build = vm.runInNewContext(source + '\nbuildHistSnapshot', {TextEncoder});
  const turns = ['旧', '中', '新'].map((reply, index) => ({
    id: String(index), reply, replyAnsi: '\x1b[31m' + '\x1b[1m'.repeat(20000) + reply
  }));
  const data = {sess:'fixture', revision:7, turns, banner:'彩'.repeat(30000)};
  const encoded = build(data);
  assert.ok(Buffer.byteLength(encoded) <= 512 * 1024);
  const cached = JSON.parse(encoded);
  assert.deepEqual(cached.turns.map(t => t.reply), ['旧', '中', '新']);
  assert.equal(cached.turns[0].replyAnsi, undefined);
  assert.equal(cached.turns[1].replyAnsi, turns[1].replyAnsi);
  assert.equal(cached.turns[2].replyAnsi, turns[2].replyAnsi);
  assert.ok(turns[0].replyAnsi);

  const oversized = {...data, turns:[{id:'large', reply:'长'.repeat(190000)}, turns[2]]};
  assert.deepEqual(JSON.parse(build(oversized)).turns, [turns[2]]);
  assert.equal(build({...data, turns:[oversized.turns[0]]}), null);
  const crowded = {...data, turns:[{id:'crowded', reply:'中'.repeat(95000)}, turns[2]]};
  assert.deepEqual(JSON.parse(build(crowded)).turns, [turns[2]]);
});

test('restored preview does not consume real revision or digest and preserves the reader scroll', async () => {
  const source = section('function histSignature(', 'const DRAFT_PREFIX') +
    section('const HIST_SNAPSHOT_LIMIT', 'function closeHistStream(') +
    section('function openHistoryOverlay(', 'function closeHistoryOverlay(');
  const classes = new Set();
  const classList = {add: name => classes.add(name), contains: name => classes.has(name)};
  const pane = {dataset:{sess:'fixture'}, classList, isConnected:true};
  const st = {sess:'fixture', lastSig:'', root:{classList}, searchEl:{value:''}, scrollView:{top:0}, stickToBottom:true};
  const cached = {sess:'fixture', revision:99, digest:'same', contentDigest:'same-body', turns:[{reply:'彩色'}]};
  const key = 'wt_hist_snap_v1:fixture';
  const stored = new Map([[key, JSON.stringify(cached)]]);
  const views = [];
  let respond;
  const openHistoryOverlay = vm.runInNewContext(source + '\nopenHistoryOverlay', {
    TextEncoder, AbortSignal, paneHistState:new Map([[pane, st]]),
    ensureHistOverlay: () => st, isSelectingInList: () => false, recordHistUserScroll() {},
    renderHistList() {}, restoreHistScroll: (_st, view) => views.push(view.top), updateSessionUsage() {},
    syncHistBtnState() {}, openHistStream() {}, fetch: () => new Promise(resolve => { respond = resolve; }),
    sessionStorage: {getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value)}
  });
  openHistoryOverlay(pane, false, 'auto');
  assert.equal(st.historyRevision, undefined);
  assert.equal(st.data.revision, 99);
  assert.equal(st.lastSig, '');
  assert.equal(stored.get(key), JSON.stringify(cached));
  assert.equal(st.stickToBottom, true);

  st.stickToBottom = false;
  st.scrollView = {top:80};
  const actual = {...cached, revision:7, turns:[{reply:'彩色', replyAnsi:'\x1b[31m彩色'}]};
  respond({ok:true, json:async () => actual});
  await new Promise(setImmediate);
  assert.equal(st.data.turns[0].replyAnsi, actual.turns[0].replyAnsi);
  assert.equal(st.historyRevision, 7);
  assert.equal(st.stickToBottom, false);
  assert.deepEqual(views, [0, 0, 80]);
  assert.equal(JSON.parse(stored.get(key)).turns[0].replyAnsi, actual.turns[0].replyAnsi);
});
