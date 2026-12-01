'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { scanNativeUsage } = require('./agy-native-usage');

const usage = (step_index, input_tokens, cache_read_tokens, output_tokens) => ({
  type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index, input_tokens, cache_read_tokens, output_tokens
});
const input = (step_index, content) => ({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index, content });
const jsonl = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
const hello = '检查手机布局是否保留全部功能';
const next = '继续检查输入框的滚动行为';

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'wt-agy-usage-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, '.gemini', 'antigravity-cli');
  const proc = path.join(temp, 'proc');
  const cwd = path.join(temp, '工作目录');
  const pid = '127';
  await Promise.all([path.join(root, 'presence'), path.join(root, 'conversations'), path.join(proc, pid), cwd]
    .map(dir => fs.mkdir(dir, { recursive: true })));
  const stat = ['S', '1', pid, pid, '1', pid, ...Array(14).fill('0'), '600'].join(' ');
  await fs.writeFile(path.join(proc, pid, 'stat'), pid + ' (agy) ' + stat);
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'));
  t.after(() => db.close());
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER, killed INTEGER)');
  const locks = new Map();
  async function saveLocks() {
    await fs.writeFile(path.join(proc, 'locks'), [...locks.values()].join('\n'));
  }
  await saveLocks();
  async function session(n, rows, {fd, parent = '', cwdOverride = cwd} = {}) {
    const id = '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
    db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, 0)')
      .run(id, JSON.stringify([pathToFileURL(cwdOverride).href]), parent, Number(Boolean(parent)));
    const file = path.join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, jsonl(rows));
    const lock = path.join(root, 'presence', id + '.lock');
    await fs.writeFile(lock, '');
    if (fd) {
      const {dev, ino} = await fs.stat(lock, {bigint:true});
      const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n);
      const minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
      locks.set(fd, fd + ': FLOCK  ADVISORY  WRITE ' + pid + ' ' + major.toString(16) + ':' + minor.toString(16) + ':' + ino + ' 0 EOF');
      await saveLocks();
    }
    return {id, file};
  }
  const { createAgySessionUsageReader } = require('./agy-session-usage');
  const read = createAgySessionUsageReader({procRoot: proc, home: temp});
  const capture = (prompts = [hello], panePath = cwd) => read({
    panePid: pid, panePath, turns: prompts.map(prompt => ({kind:'agy', prompt}))
  });
  return {root, session, capture, async unlock(fd) { locks.delete(fd); await saveLocks(); }};
}

test('AGY counts model steps once and agrees with native generation metadata', async t => {
  const f = await fixture(t);
  const plan = usage(1, 20, 80, 10);
  const {id, file} = await f.session(1, [input(0, hello), plan, plan, usage(2, 40, 160, 20),
    {...usage(3, 500, 0, 50), type: 'GENERIC'}], {fd:'7'});
  const db = new DatabaseSync(path.join(f.root, 'conversations', id + '.db'));
  db.exec('PRAGMA user_version=1; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
  // Minimal generation protobuf: usage field 4 inside chat field 1. Counts below fit two varint bytes.
  const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
  insert.run(1, Buffer.from([10, 8, 34, 6, 16, 20, 24, 10, 40, 80]));
  insert.run(2, Buffer.from([10, 9, 34, 7, 16, 40, 24, 20, 40, 160, 1]));
  db.close();
  const native = scanNativeUsage([path.join(f.root, 'conversations')]).records;
  const result = await f.capture();
  assert.deepEqual(result, {
    inputTokens: 300, outputTokens: 30, totalTokens: 330, cachedInputTokens: 240, uncachedInputTokens: 60,
    cacheHitRate: 80, lastInputTokens: 200, lastCacheHitRate: 80
  });
  assert.equal(result.inputTokens, native.reduce((sum, row) => sum + row.inputUncached + row.cacheWrite + row.cacheRead, 0));
  assert.equal(result.outputTokens, native.reduce((sum, row) => sum + row.output, 0));
  assert.deepEqual(await f.capture(), result);
  await fs.appendFile(file, jsonl([usage(4, 10, 90, 5)]));
  assert.equal((await f.capture())?.totalTokens, 435);
  await fs.appendFile(file, jsonl([usage(4, 11, 90, 5)]));
  assert.equal(await f.capture(), null);
});

test('AGY requires pane ownership, exact workspace and visible prompt evidence, and excludes child sessions', async t => {
  const f = await fixture(t);
  const {id, file} = await f.session(1, [input(0, hello), usage(1, 20, 80, 10)], {fd:'7'});
  await f.session(2, [input(0, hello), usage(1, 350, 50, 10)]);
  await f.session(3, [input(0, hello), usage(1, 700, 10, 30)], {fd:'8', parent:id});
  assert.equal((await f.capture())?.totalTokens, 110);
  assert.equal(await f.capture([hello], '/other'), null);
  assert.equal(await f.capture([next]), null);
  await f.session(4, [input(0, hello), usage(1, 600, 50, 10)], {fd:'9'});
  assert.equal(await f.capture(), null);
  await fs.appendFile(file, jsonl([input(2, next), usage(3, 20, 90, 10)]));
  assert.equal((await f.capture([hello, next]))?.totalTokens, 230);
  assert.equal(await f.capture([next, hello]), null);
  await f.unlock('7');
  assert.equal(await f.capture([hello, next]), null);
});
