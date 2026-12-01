'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

test('usage-only frames update labels with the dialog, selection and input untouched', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const source = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
  const badge = {dataset: {}};
  const details = {};
  const row = {querySelector: selector => selector === '.hist-cache-badge' ? badge : details};
  const pill = {dataset: {}};
  const snapshot = {turns: [{prompt: 'Current prompt'}], digest: 'initial', contentDigest: 'dialog'};
  const st = {
    data: snapshot, lastSig: snapshot.digest, lastContentSig: snapshot.contentDigest,
    bannerEl: {querySelector: () => row}, usagePillEl: pill
  };
  const unexpected = () => assert.fail('a usage update must bypass dialog and selection handling');
  const apply = vm.runInNewContext([
    source('function histSignature(', 'const DRAFT_PREFIX'),
    source('const exactTokens', 'function makeAgentBannerCard('),
    source('function applyHistData(', 'function isOpenHistOverlay('),
    'applyHistData'
  ].join('\n'), {
    ensureHistOverlay: () => st, isSelectingInList: unexpected, recordHistUserScroll: unexpected,
    renderHistList: unexpected, restoreHistScroll: unexpected
  });
  const sessionUsage = {
    totalTokens: 5530500, inputTokens: 5492000, cachedInputTokens: 5130000, uncachedInputTokens: 362000,
    outputTokens: 38500, cacheHitRate: 93.4086, lastInputTokens: 62000, lastCacheHitRate: 95.18
  };

  apply({}, {...snapshot, digest: 'usage', revision: 2, sessionUsage});
  assert.equal(st.data.turns, snapshot.turns);
  assert.equal(st.data.revision, 2);
  assert.equal(row.hidden, false);
  assert.equal(badge.textContent, '缓存 93.4%');
  assert.equal(badge.dataset.hit, 'high');
  assert.equal(details.textContent, '5.53M tok · 新入 362K / 命中 5.13M / 出 38.5K');
  assert.equal(pill.textContent, '93% · 5.5M');
  assert.match(row.title, /5,530,500.*62,000.*95\.18%/s);

  apply({}, {...snapshot, digest: 'output-only', revision: 3, sessionUsage: {
    totalTokens: 10, inputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0,
    outputTokens: 10, cacheHitRate: null
  }});
  assert.equal(badge.hidden, true);
  assert.equal(pill.textContent, '10');
  assert.doesNotMatch(row.title, /NaN|0\/0/);

  apply({}, {...snapshot, digest: 'clear', revision: 4, sessionUsage: null});
  assert.equal(row.hidden, true);
  assert.equal(pill.hidden, true);
  assert.equal(st.data.turns, snapshot.turns);
});
