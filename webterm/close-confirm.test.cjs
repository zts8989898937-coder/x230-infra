const { chromium } = require('/usr/lib/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('fs');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('wt_state_v1', JSON.stringify({
      version: 2,
      seq: 2,
      paneSeq: 2,
      activeId: 1,
      tabs: [
        { id: 1, name: '主任务', activePaneId: 'p1', root: { type: 'leaf', id: 'p1', sess: 'tab-one' } },
        { id: 2, name: '备用', activePaneId: 'p2', root: { type: 'leaf', id: 'p2', sess: 'tab-two' } }
      ]
    }));
    class ES { constructor() { this.readyState = 1; } addEventListener() {} close() { this.readyState = 2; } }
    window.EventSource = ES;
  });

  const page = await context.newPage();
  const errors = [];
  const closedSessions = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });

  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(__dirname + '/index.html', 'utf8') });
    if (u.pathname.startsWith('/tty')) return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (u.pathname === '/close') {
      closedSessions.push(u.searchParams.get('s'));
      return route.fulfill({ json: { killed: u.searchParams.get('s') } });
    }
    if (u.pathname === '/session-cmds') return route.fulfill({ json: { cmds: {}, agents: {} } });
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto('http://127.0.0.1:3902/');

  async function test(name, fn) {
    try { await fn(); console.log('PASS', name); }
    catch (e) { failures.push(name); console.log('FAIL', name, e.message); }
  }

  await test('clicking tab x opens confirm dialog and cancel preserves tab', async () => {
    await page.locator('.tab').first().locator('.x').click({ force: true });
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 1);
    assert.equal(closedSessions.length, 0);
    assert.equal(await page.locator('.tab').count(), 2);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'wt-confirm-cancel');
    await page.locator('#wt-confirm-cancel').click();
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 0);
    assert.equal(closedSessions.length, 0);
    assert.equal(await page.locator('.tab').count(), 2);
  });

  await test('Ctrl+W requires confirmation and Escape cancels', async () => {
    await page.keyboard.press('Control+KeyW');
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 1);
    assert.equal(closedSessions.length, 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 0);
    assert.equal(closedSessions.length, 0);
    assert.equal(await page.locator('.tab').count(), 2);
  });

  await test('confirming tab close sends /close and removes tab', async () => {
    await page.locator('.tab').first().locator('.x').click({ force: true });
    assert.match(await page.locator('#wt-confirm-title').innerText(), /主任务/);
    await page.locator('#wt-confirm-ok').click();
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 0);
    assert.deepEqual(closedSessions, ['tab-one']);
    assert.equal(await page.locator('.tab').count(), 1);
  });

  await test('closing split pane requires confirmation', async () => {
    await page.locator('#split-h').click();
    assert.equal(await page.locator('.pane.on').count(), 2);
    await page.locator('#close-pane').click();
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 1);
    assert.equal(await page.locator('.pane.on').count(), 2);
    await page.locator('#wt-confirm-cancel').click();
    assert.equal(await page.locator('.pane.on').count(), 2);

    await page.locator('#close-pane').click();
    await page.locator('#wt-confirm-ok').click();
    assert.equal(await page.locator('.pane.on').count(), 1);
    assert.equal(closedSessions.length, 2);
  });

  await test('390px mobile viewport renders confirm dialog cleanly without overflow', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.tab').first().locator('.x').click({ force: true });
    assert.equal(await page.locator('#wt-confirm-mask.open').count(), 1);
    const box = await page.locator('#wt-confirm-box').boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#wt-confirm-cancel').click();
  });

  await test('no console or page errors', async () => {
    assert.deepEqual(errors, []);
  });

  console.log(JSON.stringify({ failures }));
  await browser.close();
  process.exitCode = failures.length ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
