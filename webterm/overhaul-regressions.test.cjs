'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { chromium, devices } = require('/usr/lib/node_modules/playwright');

const serverSrc = fs.readFileSync(__dirname + '/server.js', 'utf8');
const indexHtml = fs.readFileSync(__dirname + '/index.html', 'utf8');
const snippetSetup = serverSrc.slice(serverSrc.indexOf('const TTY_THEME_STYLE'), serverSrc.indexOf('\nrefreshIndexVer(false)'));
const snippet = vm.runInNewContext(snippetSetup + '\nTTY_PATCH_SNIPPET');

function createPatchedIframeEnv(opts = {}) {
  const sent = [];
  let reloads = 0;
  const listeners = new Map();
  class Target {
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    }
    emit(name, ev) {
      for (const fn of listeners.get(name) || []) fn(ev);
    }
  }
  class Socket extends Target {
    static OPEN = 1;
    constructor() { super(); this.readyState = 1; }
    send(data) { sent.push(data); }
  }
  const window = new Target();
  window.WebSocket = Socket;
  window.innerWidth = opts.width ?? 1440;
  window.innerHeight = opts.height ?? 900;
  const document = Object.assign(new Target(), {
    hidden: opts.hidden ?? false,
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {} }),
    execCommand: () => true,
  });
  const context = {
    window, document, EventTarget: Target,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    location: { reload() { reloads++; } },
    setInterval() { return 1; }, clearInterval() {}, setTimeout(fn) { fn(); return 2; },
    TextDecoder, TextEncoder
  };
  for (const m of snippet.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInNewContext(m[1], context);
  return { window, document, sent, getReloads: () => reloads };
}

test('TTY_PATCH_SNIPPET sanitizes 2x1 ttyd AuthToken handshake and blocks tiny resize frames', () => {
  const env = createPatchedIframeEnv({ width: 0, height: 0, hidden: false });
  const ws = new env.window.WebSocket('ws://example.test');

  // 1. Handshake AuthToken frame sent while hidden with 2x1 must be rewritten to 80x24, never sent as 2x1
  const initPayload = new TextEncoder().encode(JSON.stringify({ AuthToken: 'tok', columns: 2, rows: 1 }));
  ws.send(initPayload);
  assert.equal(env.sent.length, 1);
  const decodedInit = JSON.parse(new TextDecoder().decode(env.sent[0]));
  assert.equal(decodedInit.AuthToken, 'tok');
  assert.equal(decodedInit.columns, 80);
  assert.equal(decodedInit.rows, 24);

  // 2. Tiny resize frame must be dropped even if visible
  env.window.innerWidth = 1440;
  env.window.innerHeight = 900;
  ws.send(new TextEncoder().encode('1' + JSON.stringify({ columns: 2, rows: 1 })));
  assert.equal(env.sent.length, 1);

  // 3. Valid visible resize frame goes through and updates last good size
  ws.send(new TextEncoder().encode('1' + JSON.stringify({ columns: 120, rows: 35 })));
  assert.equal(env.sent.length, 2);

  // 4. Subsequent hidden reconnect uses remembered 120x35 instead of 2x1
  env.window.innerWidth = 0;
  env.window.innerHeight = 0;
  const ws2 = new env.window.WebSocket('ws://example.test');
  ws2.send(new TextEncoder().encode(JSON.stringify({ AuthToken: 'tok2', columns: 2, rows: 1 })));
  assert.equal(env.sent.length, 3);
  const decodedInit2 = JSON.parse(new TextDecoder().decode(env.sent[2]));
  assert.equal(decodedInit2.columns, 120);
  assert.equal(decodedInit2.rows, 35);
});

test('TTY_PATCH_SNIPPET does not reload on terminal text containing Reconnect while connected', () => {
  const env = createPatchedIframeEnv();
  const ws = new env.window.WebSocket('ws://example.test');
  ws.readyState = 1; // OPEN
  env.document.emit('click', { target: { textContent: 'Reconnect' } });
  assert.equal(env.getReloads(), 0);

  // Only reloads when disconnected and target is short Reconnect button
  ws.readyState = 3; // CLOSED
  env.document.emit('click', { target: { textContent: 'Reconnect' } });
  assert.equal(env.getReloads(), 1);
});

test('UI regressions: maximize SVG, schedule status/mobile disable, fold copy guard, expired fold wakeup', async () => {
  const browser = await chromium.launch();
  try {
    // 1. Desktop checks
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('wt_state_v1', JSON.stringify({
        version: 2, seq: 1, paneSeq: 1, activeId: 1,
        tabs: [{ id: 1, name: 'reg-1', activePaneId: 'p1', root: { type: 'leaf', id: 'p1', sess: 'reg-s1' } }]
      }));
      window.EventSource = class {
        constructor(url) { this.url = url; this.readyState = 1; }
        addEventListener() {}
        close() {}
      };
    });
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: indexHtml });
      if (pathname.startsWith('/tty')) {
        return route.fulfill({
          contentType: 'text/html',
          body: '<script>window.__wtSocket={readyState:1};window.term={hasSelection:()=>true,getSelection:()=>"STOLEN_TERM_TEXT"};</script><textarea class="xterm-helper-textarea"></textarea>'
        });
      }
      if (pathname === '/history') return route.fulfill({ json: { sess: 'reg-s1', cmd: 'fish', revision: 1, turns: [{ index: 1, prompt: 'hi', reply: 'FOLD_REPLY_TEXT' }] } });
      if (pathname === '/screen') return route.fulfill({ json: { revision: 1, text: '', menuActive: '', nativeMenu: null, taskState: '' } });
      return route.fulfill({ json: { cmds: {}, agents: {} } });
    });
    await page.goto('http://127.0.0.1:3902/');
    await page.waitForSelector('.pane.on iframe');

    // Window schedule shows 已连接 for connected native terminal
    await page.click('#window-schedule');
    await page.waitForSelector('#window-schedule-panel[open]');
    const schedText = await page.locator('#window-schedule-panel .schedule-row span').first().textContent();
    assert.match(schedText, /已连接/);
    await page.keyboard.press('Escape');

    // Open fold view, check copyActiveSelection does NOT steal hidden terminal selection
    await page.click('#hist-btn');
    await page.waitForSelector('.pane-hist.open');
    const stolen = await page.evaluate(() => copyActiveSelection());
    assert.equal(stolen, false);

    // Split pane and verify maximize button keeps SVG icon instead of '⤢'
    await page.click('#split-h');
    await page.waitForTimeout(100);
    const maxHtml = await page.locator('.pane-hist.open [data-act="maximize"]').innerHTML();
    assert.match(maxHtml, /<svg\b/);
    await ctx.close();

    // 2. Mobile 390 schedule disables split buttons
    const mctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
    const mpage = await mctx.newPage();
    await mpage.addInitScript(() => {
      localStorage.setItem('wt_state_v1', JSON.stringify({
        version: 2, seq: 1, paneSeq: 1, activeId: 1,
        tabs: [{ id: 1, name: 'm-1', activePaneId: 'p1', root: { type: 'leaf', id: 'p1', sess: 'm-s1' } }]
      }));
      window.EventSource = class { addEventListener() {} close() {} };
    });
    await mpage.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: indexHtml });
      if (pathname.startsWith('/tty')) return route.fulfill({ contentType: 'text/html', body: '<script>window.__wtSocket={readyState:1};</script>' });
      if (pathname === '/history') return route.fulfill({ json: { pending: true } });
      return route.fulfill({ json: { cmds: {}, agents: {} } });
    });
    await mpage.goto('http://127.0.0.1:3902/');
    await mpage.waitForSelector('#window-schedule');
    await mpage.click('#window-schedule');
    await mpage.waitForSelector('#window-schedule-panel[open]');
    const toolStates = await mpage.evaluate(() =>
      [...document.querySelectorAll('#window-schedule-panel .schedule-tool')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled }))
    );
    assert.equal(toolStates.find(x => x.text === '左右分屏')?.disabled, true);
    assert.equal(toolStates.find(x => x.text === '上下分屏')?.disabled, true);
    await mctx.close();

    // 3. Public WAN expired session in fold view wakes up iframe on pending/404 instead of deadlocking
    const wctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const wpage = await wctx.newPage();
    await wpage.addInitScript(() => {
      localStorage.setItem('wt_state_v1', JSON.stringify({
        version: 2, seq: 1, paneSeq: 1, activeId: 1,
        tabs: [{ id: 1, name: 'wan-1', activePaneId: 'p1', root: { type: 'leaf', id: 'p1', sess: 'wan-dead' } }]
      }));
      localStorage.setItem('wt_hist_open_v1', JSON.stringify(['wan-dead']));
      window.EventSource = class { addEventListener() {} close() {} };
    });
    await wpage.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: indexHtml });
      if (pathname.startsWith('/tty')) return route.fulfill({ contentType: 'text/html', body: '<script>window.__wtSocket={readyState:1};</script>' });
      if (pathname === '/history') return route.fulfill({ json: { pending: true, sess: 'wan-dead', turns: [] } });
      return route.fulfill({ json: { cmds: {}, agents: {} } });
    });
    await wpage.goto('https://term.example.test/');
    await wpage.waitForSelector('.pane.on iframe', { state: 'attached', timeout: 5000 });
    assert.equal(await wpage.locator('.pane.on iframe').count(), 1);
    await wctx.close();
  } finally {
    await browser.close();
  }
});
