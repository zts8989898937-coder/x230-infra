'use strict';

// Executes the complete page script against a small DOM model. These checks
// cover application startup and requests, not browser layout or WebSockets.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.isConnected = true;
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => {
        const on = force === undefined ? !this.classList.contains(name) : force;
        this.classList[on ? 'add' : 'remove'](name);
        return on;
      }
    };
  }
  set innerHTML(value) { this.children = []; this._innerHTML = value; this.textContent = String(value).replace(/<[^>]*>/g, ''); }
  get innerHTML() { return this._innerHTML || ''; }
  append(...elements) { for (const element of elements) this.appendChild(element); }
  appendChild(element) { element.parentElement = this; this.children.push(element); return element; }
  replaceChildren(...elements) { this.children = []; this.append(...elements); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.isConnected = false;
  }
  matches(selector) {
    if (selector.startsWith('.')) return selector.slice(1).split('.').every(name => this.classList.contains(name));
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, right: 1440, top: 0, bottom: 900, width: 1440, height: 900 }; }
  setAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  focus() {}
}

function boot(host, state) {
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  elements.get('quota-summary').textContent = 'X230 状态加载中...';
  const storage = new Map(state === undefined ? [] : [['wt_state_v1', typeof state === 'string' ? state : JSON.stringify(state)]]);
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  const doc = {
    getElementById: id => elements.get(id) || null,
    documentElement: new Element(), body: new Element('body'), hidden: false,
    createElement: tag => new Element(tag), addEventListener() {}, querySelector() { return null; }
  };
  doc.activeElement = doc.body;
  let request = () => new Promise(() => {});
  const context = vm.createContext({
    location: { hostname: host, search: '', origin: (host.startsWith('192.') ? 'http://' : 'https://') + host },
    document: doc, navigator: { onLine: true, userAgent: '', platform: '' },
    URLSearchParams, URL, AbortSignal, crypto: webcrypto, console, performance,
    localStorage, sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: (...args) => request(...args),
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    requestAnimationFrame() {}, addEventListener() {}, Option: Element,
    ResizeObserver: class { observe() {} }
  });
  context.window = context;
  vm.runInContext(script, context, { filename: 'index.html:inline', timeout: 2000 });
  return {
    run: code => vm.runInContext(code, context, { timeout: 2000 }), elements,
    setRequest: fn => { request = fn; }
  };
}

for (const host of ['192.0.2.120', 'term.example.com']) {
  test('complete script boots with fresh storage: ' + host, () => {
    const app = boot(host);
    assert.equal(app.run('tabs.length'), 1);
    assert.equal(app.run('paneEls.size'), 1);
    assert.match(app.run('getFocusedPaneEl().querySelector("iframe").src'), /^\/tty\/\?arg=s1-[a-f0-9]{16}$/);
    const initialSession = app.run('active.root.sess');
    app.run('newTab()');
    assert.equal(app.run('tabs.length'), 2);
    assert.notEqual(app.run('active.root.sess'), initialSession);
    app.run('splitPane("h")');
    assert.equal(app.run('listLeaves(active.root).length'), 2);
    assert.equal(app.run('paneEls.size'), 3);
    assert.equal(app.run('new Set(listLeaves(active.root).map(leaf => leaf.sess)).size'), 2);
    assert.equal(app.run('[...paneEls.values()].every(pane => pane.querySelectorAll("iframe").length === 1)'), true);
  });
}

test('saved split layout restores both sessions and active pane', () => {
  const app = boot('term.example.com', {
    version: 2, seq: 7, paneSeq: 12, activeId: 7,
    tabs: [{ id: 7, name: '恢复', activePaneId: 'p12', root: {
      type: 'split', dir: 'h', ratio: .6,
      a: { type: 'leaf', id: 'p11', sess: 'restored-a' },
      b: { type: 'leaf', id: 'p12', sess: 'restored-b' }
    } }]
  });
  assert.equal(app.run('tabs.length'), 1);
  assert.equal(app.run('active.activePaneId'), 'p12');
  assert.equal(app.run('getFocusedPaneEl().querySelector("iframe").src'), '/tty/?arg=restored-b');
  assert.equal(app.run('paneEls.size'), 2);
});

test('invalid saved JSON falls back to a working new tab', () => {
  const app = boot('192.0.2.120', '{broken');
  assert.equal(app.run('tabs.length'), 1);
  assert.ok(app.run('getFocusedPaneEl().querySelector("iframe")'));
});

test('system status failures replace the loading placeholder and do not block tabs', async t => {
  for (const [name, request, detail] of [
    ['authentication', async () => ({ ok: false, status: 401 }), /HTTP 401/],
    ['upstream', async () => ({ ok: false, status: 502 }), /HTTP 502/],
    ['invalid JSON', async () => ({ ok: true, json: async () => { throw new SyntaxError('invalid JSON'); } }), /状态请求失败/],
    ['invalid payload', async () => ({ ok: true, json: async () => ({}) }), /状态请求失败/],
    ['timeout', async () => { throw new DOMException('request timed out', 'TimeoutError'); }, /状态请求失败/]
  ]) {
    await t.test(name, async () => {
      const app = boot('term.example.com');
      app.setRequest(request);
      await app.run('fetchSys()');
      assert.equal(app.elements.get('quota-summary').textContent, 'X230 状态暂不可用');
      assert.match(app.elements.get('quota-updated').textContent, detail);
      app.run('newTab()');
      assert.equal(app.run('tabs.length'), 2);
    });
  }
});

test('a subsequent system status request recovers after an HTTP failure', async () => {
  const app = boot('term.example.com');
  app.setRequest(async () => ({ ok: false, status: 401 }));
  await app.run('loadSys()');
  assert.equal(app.elements.get('quota-summary').textContent, 'X230 状态暂不可用');
  app.setRequest(async () => ({ ok: true, json: async () => ({
    host: 'fixture-host', cpu: { pct: 12 }, mem: { pct: 30, usedGB: 2, totalGB: 8 },
    tempC: 42, temps: []
  }) }));
  await app.run('loadSys()');
  assert.match(app.elements.get('quota-summary').textContent, /CPU 12%/);
  assert.equal(app.elements.get('quota-updated').textContent, 'fixture-host');
  assert.equal(app.run('sysRequest'), null);
});

test('parent upload and mobile Enter use the active local draft before remote input', async () => {
  const app = boot('term.example.com');
  const requests = [];
  app.setRequest(async (...args) => { requests.push(args); return { ok: true }; });
  app.run(`
    window.predictorCalls = [];
    getFocusedPaneEl().querySelector('iframe').contentWindow = {
      __wtInlinePredictor: {
        insertText(text) { predictorCalls.push(['insert', text]); return true; },
        handleRawKey(key) { predictorCalls.push(['key', key]); return true; }
      }
    };
  `);
  assert.equal(app.run('inject(getFocusedPaneEl(), "/tmp/image.png")'), true);
  assert.equal(await app.run('sendRawToPane(getFocusedPaneEl(), "\\r")'), true);
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(predictorCalls)')), [['insert', '/tmp/image.png'], ['key', '\r']]);
  assert.equal(requests.length, 0);
  app.run('getFocusedPaneEl().classList.add("hist-active")');
  assert.equal(await app.run('sendRawToPane(getFocusedPaneEl(), "\\x03")'), true);
  assert.equal(requests.length, 1, 'folded input must still use its existing send path');
  assert.equal(JSON.parse(requests[0][1].body).raw, '\x03');
});

test('maximizing and restoring a nested pane preserves the tree, ratios, sessions and iframe objects', () => {
 const app=boot('192.0.2.120');
 app.run('splitPane("h"); splitPane("v"); active.root.ratio=.42; active.root.b.ratio=.61; window.originalTree=JSON.stringify(active.root); window.originalFrames=[...paneEls.values()].map(p=>p.querySelector("iframe"));');
 app.run('togglePaneMaximize(active.activePaneId)');
 assert.equal(app.run('[...paneEls.values()].filter(p=>p.classList.contains("on")).length'),1);
 assert.equal(app.run('JSON.stringify(active.root)===originalTree'),true);
 assert.equal(app.run('layoutMap.size'),1);
 app.run('togglePaneMaximize(active.activePaneId)');
 assert.equal(app.run('layoutMap.size'),3);
 assert.equal(app.run('JSON.stringify(active.root)===originalTree'),true);
 assert.equal(app.run('[...paneEls.values()].every((p,i)=>p.querySelector("iframe")===originalFrames[i])'),true);
 assert.equal(app.run('JSON.parse(localStorage.getItem(STATE_KEY)).tabs[0].maxPaneId'),undefined);
});

test('splitting a maximized pane reveals and focuses the newly created pane',()=>{
 const app=boot('192.0.2.120');app.run('splitPane("h"); togglePaneMaximize(active.activePaneId); splitPane("v")');
 assert.equal(app.run('active.maxPaneId'),null);
 assert.equal(app.run('layoutMap.size'),3);
 assert.equal(app.run('getFocusedPaneEl().classList.contains("on")'),true);
});

test('mobile pane selection also switches the temporary maximized target',()=>{
 const app=boot('192.0.2.120');
 app.run('splitPane("h"); togglePaneMaximize(active.activePaneId); singlePaneMedia.matches=true; mobilePaneSelect.value=active.root.a.id; mobilePaneSelect.onchange()');
 assert.equal(app.run('active.maxPaneId===active.activePaneId && active.activePaneId===active.root.a.id'),true);
 assert.equal(app.run('getFocusedPaneEl().classList.contains("on")'),true);
 assert.equal(app.run('layoutMap.size'),1);
});
