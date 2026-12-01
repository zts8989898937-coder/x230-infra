const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const server = readFileSync(join(__dirname, 'server.js'), 'utf8');
const fontSetup = server.slice(server.indexOf('const TTY_FONT_NAME'), server.indexOf('const TTY_PATCH_SNIPPET'));

async function loadTerminalFont({loaded = true, hidden = false, started = true} = {}) {
  const calls = [];
  const term = {options: {fontFamily: 'monospace'}, fit: () => calls.push('fit')};
  const window = {term: started ? term : undefined, innerWidth: 390, innerHeight: 300};
  const document = {hidden, fonts: {load(query) {
    calls.push(query);
    return loaded ? Promise.resolve([{}]) : Promise.reject(new Error('font unavailable'));
  }}};
  const html = runInNewContext(fontSetup + '\nTTY_FONT_SNIPPET');
  runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {document, window});
  await new Promise(resolve => setImmediate(resolve));
  return {html, term, window, calls};
}

test('ttyd serves a local WOFF2 reference and fits existing cells after loading', async () => {
  const {html, term, window, calls} = await loadTerminalFont();
  const fontPath = html.match(/href="(\/fonts\/[^"]+\.woff2)" as="font"[^>]+crossorigin/)[1];
  assert.ok(html.includes('src:url("' + fontPath + '")'));
  assert.equal(readFileSync(join(__dirname, fontPath)).subarray(0, 4).toString(), 'wOF2');
  assert.equal(term.options.fontFamily, '"Webterm Nerd Mono", Menlo, Consolas, monospace');
  assert.equal(window.__wtTerminalFontFamily, term.options.fontFamily);
  assert.deepEqual(calls, ['15px "Webterm Nerd Mono"', 'fit']);
});

test('font readiness before ttyd startup is available to terminal preferences', async () => {
  const {window, calls} = await loadTerminalFont({started: false});
  const parsePatch = server.match(/var jp=JSON.parse;JSON.parse=function\(s,r\)\{.+?return v;\};/)[0];
  const family = runInNewContext(parsePatch + '\nJSON.parse(\'{"rendererType":"canvas"}\').fontFamily', {window, TOKYO: {}});
  assert.equal(family, '"Webterm Nerd Mono", Menlo, Consolas, monospace');
  assert.equal(calls.length, 1);
});

test('font failure leaves the current fallback and hidden frames defer fitting', async () => {
  const failed = await loadTerminalFont({loaded: false});
  assert.equal(failed.term.options.fontFamily, 'monospace');
  assert.equal(failed.calls.length, 1);
  const hidden = await loadTerminalFont({hidden: true});
  assert.equal(hidden.term.options.fontFamily, hidden.window.__wtTerminalFontFamily);
  assert.equal(hidden.calls.length, 1);
});
