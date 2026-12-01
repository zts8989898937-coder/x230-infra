const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the exact geometry callback used by the browser test, without Chromium.
const source = fs.readFileSync(__dirname + '/native-menu-ui.test.cjs', 'utf8');
const start = source.indexOf('el => {', source.indexOf('const rect = await locator.evaluate('));
const end = source.indexOf('\n      });', start);
function measure({ bottom = 600, parentBottom = 440, hit = true } = {}) {
  const parent = {
    clientTop: 1, clientLeft: 1, clientHeight: parentBottom - 201, clientWidth: 388,
    parentElement: null,
    getBoundingClientRect: () => ({ top: 200, left: 0 }),
  };
  const el = {
    parentElement: parent,
    getBoundingClientRect: () => ({ top: 220, bottom, left: 10, right: 380 }),
    contains: target => target === el,
  };
  return vm.runInNewContext('(' + source.slice(start, end) + '})(el)', {
    el, innerWidth: 390, innerHeight: 844,
    getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
    document: { elementFromPoint: (x, y) => hit && x >= 10 && x < 380 && y >= 220 && y < Math.min(bottom, parentBottom) ? el : parent },
  });
}
test('被内容区裁剪的预览：滑动起点取可见底部，避开底部四键', () => {
  const r = measure();
  assert.equal(r.height, 220);
  assert.equal(r.touchY, 420);
  assert.equal(r.hit, true);
  assert.ok(600 - 20 > 440, '旧算法的起点位于裁剪范围之外');
});
test('未裁剪的列表保持原来的滑动起点', () => {
  const r = measure({ bottom: 400 });
  assert.equal(r.touchY, 380);
  assert.equal(r.hit, true);
});
test('滑动起点被遮挡时报告不可命中', () => {
  assert.equal(measure({ hit: false }).hit, false);
});
