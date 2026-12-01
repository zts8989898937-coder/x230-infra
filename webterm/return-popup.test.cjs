const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { chromium, devices } = require('/usr/lib/node_modules/playwright');
const { parseNativeMenu } = require('./history-parser');

const html = readFileSync(__dirname + '/index.html', 'utf8');

for (const width of [1440, 390]) {
  test(`terminal view and picker survive tab and foreground changes at ${width}px`, { timeout: 30000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.WEBTERM_TEST_BROWSER });
    t.after(() => browser.close());
    const page = await browser.newPage({
      ...(width === 390 ? devices['iPhone 13'] : {}),
      viewport: { width, height: 844 }
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.addInitScript(() => {
      if (!localStorage.getItem('wt_state_v1')) {
        localStorage.setItem('wt_state_v1', JSON.stringify({
          version: 2, seq: 2, paneSeq: 2, activeId: 1,
          tabs: ['agent', 'shell'].map((sess, index) => ({
            id: index + 1, name: sess, activePaneId: 'p' + index,
            root: { type: 'leaf', id: 'p' + index, sess }
          }))
        }));
      }
      window.EventSource = class extends EventTarget {
        readyState = 1;
        close() { this.readyState = 2; }
      };
      let hidden = false;
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      window.setTestHidden = value => { hidden = value; };
    });

    let mode = 'picker', query = 'search', revision = 0;
    const sends = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const sess = url.searchParams.get('s');
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname.startsWith('/tty')) return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      if (url.pathname === '/session-cmds') return route.fulfill({ json: { cmds: { shell: 'fish' }, agents: { agent: 'agy' } } });
      if (url.pathname === '/history') return route.fulfill({ json: {
        sess, cmd: sess === 'agent' ? 'agy' : 'fish', turns: [],
        menuActive: sess === 'agent' ? 'Conversations' : '', revision: ++revision
      } });
      if (url.pathname === '/screen') {
        const text = sess === 'agent' && mode === 'picker'
          ? ['CLI  Other  (tab to cycle)', 'Conversations', query ? 'Search: ' + query : 'Type to search conversations...', '> only reply OK    2 steps'].join('\n')
          : mode === 'blank' ? '' : '────────────────\n> \n────────────────';
        const nativeMenu = parseNativeMenu(text, 'agy');
        return route.fulfill({ json: { text, nativeMenu, menuActive: nativeMenu?.title || '', revision: ++revision } });
      }
      if (url.pathname === '/send') {
        sends.push(route.request().postDataJSON());
        query = ''; // AGY can consume Escape to clear search while leaving the same picker up.
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('http://127.0.0.1:3902/');
    const agent = page.locator('.pane[data-sess="agent"]');
    const shell = page.locator('.pane[data-sess="shell"]');
    const picker = agent.locator('.hist-native');
    const tab = name => page.locator('.tab').getByText(name, { exact: true });
    const visit = async name => { await tab(name).click(); };
    const waitForScreen = () => page.waitForFunction(() => {
      const st = paneHistState.get(getFocusedPaneEl());
      return st && !st.liveBusy && !st.root.classList.contains('hist-screen-stale');
    });
    const resume = async () => {
      await page.evaluate(() => {
        setTestHidden(true);
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
        setTestHidden(false);
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        window.dispatchEvent(new Event('focus'));
      });
      await page.waitForFunction(() => backgroundSince === null);
    };

    await t.test('a cancelled picker stays dismissed through residual and blank frames', async () => {
      await picker.getByRole('button', { name: '打开菜单' }).click();
      const dialog = picker.getByRole('dialog', { name: '交互菜单' });
      await dialog.getByText('选择会话', { exact: true }).waitFor();
      await dialog.getByRole('button', { name: 'Esc 返回' }).click();
      await picker.waitFor({ state: 'hidden', timeout: 2500 });
      assert.deepEqual(sends, [{ s: 'agent', raw: '\x1b' }]);
      mode = 'blank';
      await visit('shell');
      await visit('agent');
      await resume();
      await waitForScreen();
      assert.equal(await picker.isVisible(), false);
      mode = 'picker';
      await resume();
      await waitForScreen();
      assert.equal(await picker.isVisible(), false);

      mode = 'closed';
      await resume();
      await page.waitForFunction(() => !paneHistState.get(getFocusedPaneEl()).dismissedMenu);
      mode = 'picker';
      await picker.waitFor({ timeout: 6000 });
    });

    await t.test('the default page keeps the original terminal selected across tab changes, resume and reload', async () => {
      mode = 'picker';
      await picker.waitFor();
      await agent.getByRole('button', { name: '画面', exact: true }).click();
      await agent.locator('.pane-hist').waitFor({ state: 'hidden', timeout: 2500 });
      await agent.locator('iframe').waitFor({ state: 'visible', timeout: 2500 });
      await visit('shell');
      assert.equal(await shell.locator('.hist-native').isVisible(), false);
      await visit('agent');
      await resume();
      await page.evaluate(() => pollActiveAgentFold());
      assert.equal(await agent.locator('.pane-hist').isVisible(), false);
      await agent.locator('iframe').waitFor({ state: 'visible', timeout: 2500 });
      await page.reload();
      await resume();
      await page.evaluate(() => pollActiveAgentFold());
      assert.equal(await agent.locator('.pane-hist').isVisible(), false);
      await page.locator('#hist-btn').click();
      await picker.waitFor();
    });

    await t.test('preview stays hidden and a stale picker DOM is hidden while revalidating', async () => {
      mode = 'picker';
      await picker.waitFor();
      const preview = agent.locator('.hist-live');
      assert.equal(await agent.locator('[data-act="live"]').count(), 0);
      assert.equal(await preview.isVisible(), false);
      await visit('shell');
      mode = 'closed';
      await page.evaluate(() => {
        const fetchScreen = window.fetch;
        window.fetch = async (url, options) => {
          if (String(url).startsWith('/screen?')) {
            window.fetch = fetchScreen;
            await new Promise(resolve => { window.releaseTestScreen = resolve; });
          }
          return fetchScreen(url, options);
        };
      });
      await visit('agent');
      await page.waitForFunction(() => window.releaseTestScreen);
      assert.equal(await picker.isVisible(), false);
      await page.evaluate(() => window.releaseTestScreen());
      await waitForScreen();
      assert.equal(await preview.isVisible(), false);
      await resume();
      assert.equal(await preview.isVisible(), false);
    });

    assert.deepEqual(errors, []);
  });
}
