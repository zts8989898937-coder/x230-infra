const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
const source = html.slice(html.indexOf('const iosViewport ='), html.indexOf('(function setupMobileKeybar'));

function iphoneViewport() {
  const properties = new Map();
  const root = {
    style: { setProperty: (key, value) => properties.set(key, value) },
    classList: { toggle: (key, on) => properties.set(key, on) }
  };
  const viewport = Object.assign(new EventTarget(), {height: 760, offsetTop: 0, scale: 1});
  const window = Object.assign(new EventTarget(), {innerWidth: 390, innerHeight: 760, visualViewport: viewport});
  const app = {style: {}};
  const document = Object.assign(new EventTarget(), {
    documentElement: root, getElementById: () => app, hidden: false,
    activeElement: { matches: () => true }
  });
  const frames = [];
  const timers = new Map();
  let timerId = 0;
  function flush() {
    while (frames.length) frames.shift()();
  }
  runInNewContext(source, {
    window, document, navigator: {userAgent: 'iPhone'},
    requestAnimationFrame: fn => frames.push(fn),
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  return { properties, viewport, window, document, flush, settle() {
    for (const fn of [...timers.values()]) fn();
    timers.clear();
    flush();
  } };
}

test('terminal and clipped wallpaper share the visible rectangle', () => {
  const { properties, viewport, flush } = iphoneViewport();
  assert.ok(/#app,#wall-backdrop\{[^}]*position:fixed[^}]*--wt-viewport-top[^}]*--wt-viewport-height/.test(html),
    'the app and wallpaper use the same fixed bounds');
  assert.ok(/#wall-backdrop\{[^}]*overflow:hidden/.test(html), 'the wallpaper is clipped');
  viewport.offsetTop = 42;
  viewport.height = 418;
  viewport.dispatchEvent(new Event('scroll'));
  flush();
  assert.equal(properties.get('--wt-viewport-top'), '42px');
  assert.equal(properties.get('--wt-viewport-height'), '418px');
  assert.equal(properties.get('kb-open'), true);
});

test('pinch zoom and elastic scrolling do not move the layout', () => {
  const {properties, viewport, flush} = iphoneViewport();
  Object.assign(viewport, {scale: 2, height: 380, offsetTop: 30});
  viewport.dispatchEvent(new Event('resize'));
  flush();
  assert.equal(properties.get('--wt-viewport-top'), '0px');
  assert.equal(properties.get('--wt-viewport-height'), '760px');
  Object.assign(viewport, {scale: 1, height: 760, offsetTop: -30});
  viewport.dispatchEvent(new Event('scroll'));
  flush();
  assert.equal(properties.get('--wt-viewport-top'), '0px');
  assert.equal(properties.get('kb-open'), false);
});

test('keyboard remains detected if Safari shrinks both viewports', () => {
  const { properties, viewport, window, flush } = iphoneViewport();
  window.innerHeight = viewport.height = 418;
  window.dispatchEvent(new Event('resize'));
  flush();
  assert.equal(properties.get('kb-open'), true);
  window.innerHeight = viewport.height = 760;
  viewport.dispatchEvent(new Event('resize'));
  flush();
  assert.equal(properties.get('kb-open'), false);
});

test('rotating into a shorter layout resets the keyboard baseline', () => {
  const { properties, viewport, window, flush, settle } = iphoneViewport();
  window.innerWidth = 844;
  window.innerHeight = viewport.height = 342;
  window.dispatchEvent(new Event('orientationchange'));
  flush();
  assert.equal(properties.get('kb-open'), false);
  viewport.height = 198;
  viewport.offsetTop = 18;
  viewport.dispatchEvent(new Event('resize'));
  flush();
  assert.equal(properties.get('kb-open'), true);
  window.dispatchEvent(new Event('pageshow'));
  flush();
  viewport.height = 342;
  viewport.offsetTop = 0;
  settle();
  assert.equal(properties.get('--wt-viewport-top'), '0px');
  assert.equal(properties.get('--wt-viewport-height'), '342px');
  assert.equal(properties.get('kb-open'), false);
});
