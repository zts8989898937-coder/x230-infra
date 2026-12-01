'use strict';
const { chromium, webkit } = require('/usr/lib/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const sess = 'session-usage-fixture';
const usage = {
  totalTokens: 5530500, inputTokens: 5492000, cachedInputTokens: 5130000, uncachedInputTokens: 362000,
  outputTokens: 38500, cacheHitRate: 93.4086, lastInputTokens: 62000, lastCacheHitRate: 95.18
};
const snapshot = {
  sess, cmd: 'codex', agent: 'codex', runningAgent: 'codex', model: 'GPT-6.2-Sol medium',
  paneIdentity: '%1:100', threadId: 'fixture-thread', historySource: 'codex-rollout',
  digest: 'initial', contentDigest: 'same-dialogue', revision: 1, sessionUsage: usage,
  turns: [
    {id:'first', index:1, prompt:'Earlier prompt', reply:'Earlier response', lineCount:1},
    {id:'last', index:2, prompt:'Current prompt', reply:Array.from({length:100}, (_, i) => 'Response line ' + i).join('\n'), lineCount:100}
  ]
};

test('session usage renders and streams without changing scroll, selection or draft', async t => {
  const engine = process.env.WEBTERM_TEST_WEBKIT ? webkit : chromium;
  const browser = await engine.launch({executablePath: process.env.WEBTERM_TEST_BROWSER});
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    await t.test(width + 'px', async t => {
      const fixture = width === 1440 ? snapshot : {
        ...snapshot, cmd:'agy', agent:'agy', runningAgent:'agy', historySource:'terminal',
        model:'Gemini 4 Hydrogen · high', threadId:undefined
      };
      const context = await browser.newContext({viewport:{width, height:900}});
      t.after(() => context.close());
      await context.addInitScript(sess => {
        if (window.top !== window) return;
        localStorage.setItem('wt_state_v1', JSON.stringify({
          version:2, seq:1, paneSeq:1, activeId:1, tabs:[
            {id:1, name:'用量检查', activePaneId:'p1', root:{type:'leaf', id:'p1', sess}}
          ]
        }));
        window.EventSource = class extends EventTarget {
          constructor(url) {
            super();
            this.readyState = 1;
            if (url.startsWith('/history-stream')) window.historyStream = this;
          }
          close() { this.readyState = 2; }
        };
      }, sess);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.route('**/*', route => {
        const {pathname} = new URL(route.request().url());
        if (pathname === '/') return route.fulfill({contentType:'text/html', body:html});
        if (pathname === '/history') return route.fulfill({json:fixture});
        if (pathname.startsWith('/tty')) return route.fulfill({contentType:'text/html', body:'<body></body>'});
        if (pathname === '/screen') return route.fulfill({json:{text:''}});
        if (pathname.startsWith('/fonts/')) return route.fulfill({path:path.join(__dirname, pathname.slice(1))});
        if (pathname.startsWith('/icon-')) return route.fulfill({path:path.join(__dirname, pathname.slice(1))});
        return route.fulfill({json:{}});
      });
      await page.goto('http://127.0.0.1:3902/');
      await page.waitForFunction(() => window.historyStream?.readyState === 1);
      const emit = (event, data) => page.evaluate(({event, data}) => {
        historyStream.dispatchEvent(new MessageEvent(event, {data:JSON.stringify(data)}));
      }, {event, data});
      await emit('hist', fixture);
      const row = page.locator('.hist-agent-usage');
      const badge = row.locator('.hist-cache-badge');
      await row.waitFor({timeout:2500});
      assert.equal(await badge.innerText(), '缓存 93.4%');
      assert.match(await row.innerText(), /5\.53M tok.*362K.*5\.13M.*38\.5K/s);
      assert.match(await row.getAttribute('title'), /5,530,500.*62,000.*95\.18%/s);

      assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      await page.locator('.hist-input').fill('keep this draft');
      const list = page.locator('.hist-list');
      await list.evaluate(el => {
        el.scrollTop = 140;
        window.usageTurn = el.querySelector('.hist-turn');
      });
      await page.waitForFunction(() => document.querySelector('.hist-list').scrollTop > 0);
      const before = await list.evaluate(el => {
        const text = el.querySelector('.hist-prompt').firstChild;
        const selection = window.getSelection();
        selection.setBaseAndExtent(text, 0, text, 7);
        return el.scrollTop;
      });
      await emit('hist-meta', {
        baseDigest:'initial', digest:'updated', contentDigest:'same-dialogue', revision:2,
        sessionUsage:{...usage, totalTokens:6030500, inputTokens:5992000,
          cachedInputTokens:4210000, uncachedInputTokens:1782000, cacheHitRate:70.26}
      });
      await page.waitForFunction(() => document.querySelector('.hist-cache-badge')?.textContent === '缓存 70.3%');
      assert.equal(await list.evaluate(el => el.scrollTop), before);
      assert.ok(await list.evaluate(el => el.querySelector('.hist-turn') === window.usageTurn));
      assert.equal(await page.locator('.hist-input').inputValue(), 'keep this draft');
      assert.equal(await page.evaluate(() => window.getSelection().toString()), 'Current');
      await page.evaluate(() => window.getSelection().removeAllRanges());

      await page.setViewportSize({width, height:500});
      const pill = page.locator('.hist-usage-pill');
      await pill.waitFor({timeout:2500});
      assert.equal(await pill.innerText(), '70% · 6M');
      assert.ok(await page.evaluate(() => {
        const bar = document.querySelector('.hist-bar');
        return bar.scrollWidth <= bar.clientWidth &&
          document.querySelector('.hist-list').scrollWidth <= document.querySelector('.hist-list').clientWidth &&
          document.documentElement.scrollWidth <= innerWidth &&
          [...bar.querySelectorAll('.hist-btn')].every(button => button.getBoundingClientRect().right <= bar.getBoundingClientRect().right);
      }));
      await emit('hist-meta', {
        baseDigest:'updated', digest:'no-usage', contentDigest:'same-dialogue', revision:3, sessionUsage:null
      });
      await pill.waitFor({state:'hidden', timeout:2500});
      assert.equal(await row.getAttribute('hidden'), '');
      assert.deepEqual(errors, []);
    });
  }
});
