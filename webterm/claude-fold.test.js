'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const parser = require('./history-parser');

const sessionId = 'fecb3647-76dc-4548-99a1-5136ec20ca77';
const otherId = '12345678-1234-1234-1234-123456789abc';
const capture = [
  '╭╴zts at /', '╰─ shell', '', '* Gusting… (15s · ↓ 200 tokens)',
  '────────────────────', '❯\u00a0', '────────────────────',
  '  Sonnet 5.5 | ctx 12% (121k/1.0M) | in 121k / out 1k',
  '  ⏵⏵ bypass permissions on · 1 monitor',
].join('\n');

const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const serverPart = (start, end) => server.slice(server.indexOf(start), server.indexOf(end));
const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const terminalTaskState = vm.runInNewContext(page.slice(page.indexOf('function terminalTaskState('),
  page.indexOf('const TOKYO_BASE')) + '\nterminalTaskState');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'webterm-claude-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(base, 'sessions'));
  fs.mkdirSync(path.join(base, 'projects'));
  const record = (type, content, fields = {}) => ({
    type, sessionId, uuid: 'fixture-' + ++sequence, cwd: '/changed',
    message: { role: type, content }, ...fields,
  });
  let sequence = 0;
  const register = fields => fs.writeFileSync(path.join(base, 'sessions', '35.json'), JSON.stringify({
    pid: 35, procStart: '200', kind: 'interactive', cwd: '/', sessionId, tmux: 'wt-fixture:@42.%17', ...fields,
  }));
  const file = (project = '-', id = sessionId) => {
    const dir = path.join(base, 'projects', project);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, id + '.jsonl');
  };
  const write = (file, records) => fs.writeFileSync(file, records.map(line => JSON.stringify(line) + '\n').join(''));
  const user = (value, fields) => record('user', value, fields);
  const answer = (text, fields) => record('assistant', [{ type: 'text', text }], fields);
  const screen = { text: capture, cmd: '2.1.312', title: '✳ Claude Code', cwd: '/' };
  const processStat = (pid, start) => {
    const fields = Array(20).fill('0');
    fields[5] = '35';
    fields[19] = start;
    return pid + ' (fixture) ' + fields.join(' ');
  };
  let readClaudeHistory;
  try {
    readClaudeHistory = require('./claude-history').createClaudeHistoryReader({ base });
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes("'./claude-history'")) throw error;
  }
  const context = vm.createContext({
    ...parser, URL, readClaudeHistory, captureInFlight: new Map(), sessionBannerCache: new Map(),
    sessionHistoryState: new Map(), nextCaptureRevision: () => ++sequence, validSession: () => true,
    sendJson: (res, status, body) => Object.assign(res, { status, body }),
    fs: { promises: { async readFile(file) {
      if (file === '/proc/10/stat') return processStat('10', '100');
      if (file === '/proc/35/stat') return processStat('35', '200');
      throw new Error('Process not found');
    } } },
    execFile(_cmd, args, _opts, done) {
      const metadata = [screen.cmd, screen.title];
      if (args.includes('-S')) metadata.push(screen.cwd, '%17', '10');
      done(null, '__WT_META__\t' + metadata.join('\t') + '\n' + screen.text);
    },
  });
  const api = vm.runInContext([
    serverPart('function handleScreen(', 'const TMUX_RAW_KEYS'),
    serverPart('async function ' + (server.includes('async function foregroundProcessKey') ?
      'foregroundProcessKey' : 'codexProcessKey'), 'let cmdsCache'),
    '({captureSessionHistory, handleScreen})',
  ].join('\n'), context);
  return {
    register, file, write, user, answer, record, screen,
    history: () => new Promise((resolve, reject) => api.captureSessionHistory('fixture',
      (error, payload) => error ? reject(error) : resolve(payload))),
    currentScreen() {
      const result = {};
      api.handleScreen({url: '/screen?s=fixture'}, result);
      assert.equal(result.status, 200);
      return result.body;
    },
  };
}

test('Claude root pane recovers its exact native thread with no prompts left in capture', async t => {
  const f = fixture(t);
  f.register();
  f.write(f.file(), [
    f.user('第一轮'), f.answer('第一段'), f.answer('第二段'),
    f.user([{type: 'tool_result', content: 'private tool output'}]),
    f.user('automatic context', {isMeta: true}), f.user('<task-notification>background</task-notification>'),
    f.answer('other thread', {sessionId: otherId}),
    f.answer('agent branch', {isSidechain: true}),
    f.user([{type: 'text', text: '第二轮'}, {type: 'image', source: {data: 'private payload'}}]),
  ]);
  f.write(f.file('-', otherId), [f.user('错误的根目录会话', {sessionId: otherId})]);
  const data = await f.history();
  assert.equal(data.runningAgent, 'claude');
  assert.equal(data.model, 'Sonnet 5.5');
  assert.equal(data.historySource, 'claude-jsonl');
  assert.equal(data.threadId, sessionId);
  assert.equal(data.turns.length, 2);
  assert.equal(data.turns[0].reply, '第一段\n\n第二段');
  assert.equal(data.turns[1].prompt, '第二轮');
  assert.equal(data.turns[1].reply, '');
});

test('Claude exact UUID lookup handles encoded project names and later working directory changes', async t => {
  const f = fixture(t);
  f.register({ cwd: '/new location' });
  f.screen.cwd = '/other/current';
  f.write(f.file('-path-with-dots-project'), [f.user('原项目'), f.answer('已找到')]);
  assert.equal((await f.history()).turns[0]?.reply, '已找到');
  f.write(f.file('-duplicate-project'), [f.user('duplicate')]);
  // Re-registering a different session never reuses the previous cached history.
  f.register({ sessionId: otherId });
  f.write(f.file('-a', otherId), [f.user('A', {sessionId: otherId})]);
  f.write(f.file('-b', otherId), [f.user('B', {sessionId: otherId})]);
  assert.equal((await f.history()).historySource, 'terminal');
});

test('Claude rejects stale PID, another pane, and shell playback, and uses visible turns as fallback', async t => {
  const f = fixture(t);
  f.write(f.file(), [f.user('private native turn'), f.answer('private native reply')]);
  f.screen.text = '❯ 终端可见\n\n● 此处回复\n\n' + capture.split('\n').slice(4).join('\n');
  for (const record of [{ procStart: '199' }, { tmux: 'wt-other:@42.%17' }, { tmux: 'wt-fixture:@42.%18' }]) {
    f.register(record);
    const history = await f.history();
    assert.equal(history.historySource, 'terminal');
    assert.equal(history.turns[0]?.prompt, '终端可见');
  }
  f.register();
  f.screen.cmd = 'fish';
  assert.equal((await f.history()).historySource, 'terminal');
  assert.equal(f.currentScreen().taskState, '');
});

test('Claude history follows complete JSONL lines, keeps turn identity, and resets after replacement', async t => {
  const f = fixture(t);
  f.register();
  const file = f.file();
  f.write(file, [f.user('有效提问')]);
  const initial = await f.history();
  const line = Buffer.from(JSON.stringify(f.answer('答案🌿')) + '\n');
  const split = line.indexOf(Buffer.from('🌿')) + 1;
  fs.appendFileSync(file, line.subarray(0, split));
  assert.equal((await f.history()).turns[0]?.reply, '');
  fs.appendFileSync(file, line.subarray(split));
  const updated = await f.history();
  assert.ok(updated.turns[0]?.id);
  assert.equal(updated.turns[0].id, initial.turns[0].id);
  assert.equal(updated.turns[0].reply, '答案🌿');
  f.write(file + '.replacement', [f.user('新文件'), f.answer('新回复')]);
  fs.renameSync(file + '.replacement', file);
  assert.equal((await f.history()).turns[0]?.prompt, '新文件');
});

test('Claude current screen state reaches the fold badge across running and input frames', t => {
  const f = fixture(t);
  assert.equal(terminalTaskState('claude', f.currentScreen()), 'running');
  f.screen.text = capture.replace('* Gusting… (15s · ↓ 200 tokens)', '✻ Brewed for 15s · 1 monitor still running');
  assert.equal(terminalTaskState('claude', f.currentScreen()), 'input');
});
