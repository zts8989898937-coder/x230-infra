const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { chromium } = require('/usr/lib/node_modules/playwright');
const { parseNativeMenu } = require('./history-parser');

const html = readFileSync(process.env.WEBTERM_TEST_INDEX || __dirname + '/index.html', 'utf8');

for (const width of [1440, 390]) {
  test(`native menu at ${width}px`, { timeout: 30000 }, async t => {
    let step = '启动浏览器', complete = false;
    t.after(() => { if (!complete) t.diagnostic(`${width}px 停在：${step}`); });
    const mobile = width === 390;
    const browser = await chromium.launch({ executablePath: process.env.WEBTERM_TEST_BROWSER });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: mobile, isMobile: mobile });
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(10000);
    const errors = { console: [], page: [] };
    page.on('console', e => { if (e.type() === 'error') errors.console.push(e.text()); });
    page.on('pageerror', e => errors.page.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('wt_state_v1', JSON.stringify({
        version: 2, seq: 1, paneSeq: 1, activeId: 1, tabs: [
          { id: 1, name: 'fixture', activePaneId: 'p1', root: { type: 'leaf', id: 'p1', sess: 'fixture' } }
        ]
      }));
      window.EventSource = class extends EventTarget {
        readyState = 1;
        close() { this.readyState = 2; }
      };
    });

    let selected = 2, mode = 'agy', query = '', tab = 0, revision = 0, screenMiss = false, slowSend = false;
    const sends = [];
    const rows = Array.from({ length: 16 }, (_, i) => 'Conversation ' + (i + 1));
    const down = '\x1b[B', up = '\x1b[A';
    function screen() {
      if (screenMiss || mode === 'closed') return { text: 'ready', menuActive: '', revision: ++revision };
      if (mode === 'generic') return {
        text: Array.from({ length: 30 }, (_, i) => 'Preview line ' + i).join('\n') + '\nupdate ' + revision,
        menuActive: 'Settings', revision: ++revision
      };
      const visible = rows.filter(label => label.includes(query));
      const text = mode === 'agy'
        ? [tab ? 'CLI  \x1b[4mOther\x1b[0m  (tab to cycle)' : '\x1b[4mCLI\x1b[0m  Other  (tab to cycle)', '', 'Conversations',
          query ? 'Search: ' + query : 'Type to search conversations...',
          ...(visible.length ? visible.map((label, i) => (i === selected ? '> ' : '  ') + label + '    25 steps') : ['No matching conversations'])].join('\n')
        : ['Select Model', ...['Sol', 'Astra', 'Terra', 'Luna'].map((label, i) =>
          (i === selected ? '› ' : '  ') + (i + 1) + '. ' + label), 'enter select · esc back'].join('\n');
      const nativeMenu = parseNativeMenu(text, mode);
      return { text, nativeMenu, menuActive: mode === 'agy' ? 'Conversations' : 'Select Model', revision: ++revision };
    }

    await page.route('**/*', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (pathname.startsWith('/tty')) return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      if (pathname === '/screen') return route.fulfill({ json: screen() });
      if (pathname === '/send') {
        const { raw } = route.request().postDataJSON();
        sends.push(raw);
        if (slowSend) await new Promise(resolve => setTimeout(resolve, 200));
        for (const key of raw.match(/\x1b\[[AB]|[^]/gu)) {
          if (key === up) selected = Math.max(selected - 1, 0);
          else if (key === down) selected = Math.max(0, Math.min(selected + 1, (mode === 'codex' ? 4 : rows.filter(label => label.includes(query)).length) - 1));
          else if (key === '\t') { tab ^= 1; selected = 0; }
          else if (key === '\r') mode = 'closed';
          else if (key === '\x7f') { query = query.slice(0, -1); selected = 0; }
          else { query += key; selected = 0; }
        }
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { pending: true, cmds: {}, agents: {} } });
    });
    await page.goto('http://127.0.0.1:3902/');
    await page.evaluate(async () => {
      window.pane = getFocusedPaneEl();
      window.st = ensureHistOverlay(pane);
      clearInterval(st.liveTimer);
      pane.classList.add('hist-active');
      st.root.classList.add('open');
      applyHistData(pane, { sess: 'fixture', cmd: 'agy', agent: 'agy', turns: [], menuActive: 'Conversations' });
      openHistStream(pane);
    });
    const refresh = () => page.evaluate(() => st.refreshLive(true));
    const panel = page.locator('.hist-native');
    const modal = panel.locator('.hist-native-modal');
    const openMenu = async () => { if (!await modal.isVisible()) await click(panel.getByRole('button',{name:'打开菜单',exact:true})); };
    const options = panel.locator('.hist-native-options');
    const cardArrow = dir => panel.locator(`[data-native-action="${dir}"]`);
    const composeArrow = dir => page.locator(`.hist-compose [data-terminal-key="${dir}"]`);
    const click = locator => mobile ? locator.tap() : locator.click();
    const waitSends = count => assertEventually(() => assert.equal(sends.length, count));

    step = '等待初始会话列表';
    await panel.getByRole('button',{name:'打开菜单',exact:true}).waitFor();
    await openMenu();
    await panel.locator('[data-native-option="15"]').waitFor();
    await page.evaluate(() => {
      window.initialList = st.root.querySelector('.hist-native-options');
      window.hideCount = 0;
      new MutationObserver(records => { hideCount += records.length; }).observe(
        initialList.closest('.hist-native'), { attributes: true, attributeFilter: ['hidden'] });
    });

    // Use a browser gesture rather than assigning scrollTop to test the actual hit area.
    async function scroll(locator) {
      // boundingBox includes parts clipped by .hist-native-content. A touch
      // starting there hits the footer instead and never scrolls the preview.
      const rect = await locator.evaluate(el => {
        const r = el.getBoundingClientRect();
        let left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
        let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent), p = parent.getBoundingClientRect();
          if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
            top = Math.max(top, p.top + parent.clientTop);
            bottom = Math.min(bottom, p.top + parent.clientTop + parent.clientHeight);
          }
          if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
            left = Math.max(left, p.left + parent.clientLeft);
            right = Math.min(right, p.left + parent.clientLeft + parent.clientWidth);
          }
          if (parent.matches?.('dialog[open]')) break;
        }
        const x = (left + right) / 2, y = bottom - Math.min(20, (bottom - top) / 2);
        return { x: left, y: top, width: right - left, height: bottom - top,
          touchY: y, hit: el.contains(document.elementFromPoint(x, y)) };
      });
      assert.ok(rect.width > 0 && rect.height > 0 && rect.hit,
        `${step}: 滑动起点必须在滚动区的可见且可命中区域 ${JSON.stringify(rect)}`);
      if (mobile) {
        const cdp = await page.context().newCDPSession(page);
        const x = Math.round(rect.x + rect.width / 2);
        const y = Math.round(rect.touchY);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let dy = 20; dy <= 160; dy += 20) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - dy }] });
          await page.waitForTimeout(26);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await page.mouse.wheel(0, 180);
      }
      await page.waitForFunction(el => el.scrollTop > 80, await locator.elementHandle());
      await page.waitForTimeout(600);
      return locator.evaluate(el => el.scrollTop);
    }
    step = '触摸/滚轮滚动会话列表';
    const top = await scroll(options);
    const before = await panel.boundingBox();
    await page.evaluate(() => st.es.dispatchEvent(new MessageEvent('hist', { data: JSON.stringify({
      sess: 'fixture', cmd: 'agy', agent: 'agy', turns: [], menuActive: '', revision: 1000, digest: 'history-disagrees'
    }) })));
    await page.waitForFunction(() => st.lastSig === 'history-disagrees' && !st.liveBusy);
    screenMiss = true;
    await refresh();
    screenMiss = false;
    await refresh();
    assert.equal(await options.evaluate(el => el === initialList && el.scrollTop), top);
    assert.equal(await page.evaluate(() => hideCount), 0);
    assert.deepEqual(await panel.boundingBox(), before);

    step = '模态浮层方向键排队';
    slowSend = true;
    await click(cardArrow('up'));
    await click(cardArrow('down'));
    await waitSends(2);
    assert.deepEqual(sends, [up, down]);
    slowSend = false;
    await page.waitForFunction(() => !st.nativeBusy);

    step = '选择会话 9';
    await click(panel.locator('[data-native-option="9"]'));
    await waitSends(3);
    assert.equal(sends[2], down.repeat(7));
    await page.waitForFunction(() => document.querySelector('[data-native-option="9"]').getAttribute('aria-pressed') === 'true');
    step = '搜索会话并提交';
    const search = panel.getByRole('searchbox');
    await search.fill('Conversation 1');
    await search.press('Enter');
    await waitSends(4);
    assert.equal(sends[3], 'Conversation 1');
    step = '展开更多按键并切换 Tab';
    await click(panel.getByRole('button', { name: '更多按键', exact: true }));
    await click(panel.locator('[data-native-action="tab"]'));
    await waitSends(5);
    assert.equal(sends[4], '\t');
    await page.waitForFunction(() => !st.nativeBusy && !st.liveBusy && st.nativeMenu.signature.includes('\\u001b[4mOther'));

    step = '批量向下导航';
    const filteredCount = rows.filter(label => label.includes(query)).length;
    await click(panel.locator('[data-native-action="batchdown"]'));
    await waitSends(6);
    assert.equal(sends[5], down.repeat(filteredCount));
    await page.waitForFunction(count => !st.nativeBusy && st.nativeMenu.selected === count - 1, filteredCount);

    // Another client changes the actual capture while the browser still displays the old list.
    step = '外部修改会话后的刷新';
    rows[0] = 'Conversation 1 renamed';
    await click(panel.locator('[data-native-option="0"]'));
    await panel.locator('[data-native-option="0"]').getByText('Conversation 1 renamed').waitFor();
    assert.equal(sends.length, 6);
    await click(panel.locator('[data-native-action="confirm"]'));
    await waitSends(7);
    assert.equal(sends[6], '\r');
    await page.waitForFunction(() => !st.nativeBusy);

    step = 'Codex 菜单方向键';
    mode = 'codex';
    selected = 1;
    await refresh();
    await openMenu();
    await click(cardArrow('down'));
    await click(cardArrow('up'));
    await waitSends(9);
    assert.deepEqual(sends.slice(7), [down, up]);
    await page.waitForFunction(() => !st.nativeBusy && !st.liveBusy);

    step = '通用预览滚动';
    mode = 'generic';
    await refresh();
    const preview = panel.locator('.hist-native-preview');
    await openMenu();
    // The preview owns both axes; the content wrapper only lays it out.
    const scroller = preview;
    assert.equal(await scroller.evaluate(el => el.scrollHeight > el.clientHeight), true);
    const previewTop = await scroll(scroller);
    await preview.evaluate(el => { window.preview = el; });
    for (let i = 0; i < 3; i++) await refresh();
    assert.equal(await preview.evaluate(el => el === window.preview && el.scrollTop), previewTop);

    step = '关闭菜单';
    mode = 'closed';
    await refresh();
    await refresh();
    assert.equal(await panel.isVisible(), false);
    if (mobile) {
      step = '手机输入区方向键';
      await click(composeArrow('up'));
      await waitSends(10);
      await page.evaluate(() => {
        st.root.classList.remove('open');
        pane.classList.remove('hist-active');
      });
      step = '手机底栏方向键';
      await click(page.locator('[data-mkey="down"]'));
      await waitSends(11);
      assert.deepEqual(sends.slice(9), [up, down]);
    }
    assert.deepEqual(errors, { console: [], page: [] });
    complete = true;
    console.log(`${width}px: 0 console error / 0 pageerror`);
  });
}

async function assertEventually(check) {
  for (let attempt = 0; ; attempt++) {
    try { check(); return; } catch (error) {
      if (attempt >= 100) throw error;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
}
