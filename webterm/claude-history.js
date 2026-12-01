'use strict';

const fs = require('node:fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('node:fs').constants;
const os = require('node:os');
const path = require('node:path');

const SESSION_ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const INTERNAL_USER_RE = /^<(?:command-name|local-command-(?:stdout|stderr|caveat)|task-notification|system-reminder)>/i;
const READ_FLAGS = O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
const CHUNK_BYTES = 256 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_VISIBLE_CHARS = 2 * 1024 * 1024;

function messageText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim()).filter(Boolean).join('\n\n');
}

function appendRecord(state, record, sessionId) {
  if (record?.sessionId !== sessionId || record.isSidechain || record.isMeta || record.isApiErrorMessage) return;
  const {type, message} = record;
  if ((type !== 'user' && type !== 'assistant') || message?.role !== type) return;
  let text = messageText(message.content);
  if (type === 'user') {
    if (INTERNAL_USER_RE.test(text) || record.promptSource === 'system') return;
    if (!text && Array.isArray(message.content) && message.content.some(block => block?.type === 'image')) text = '[图片]';
    if (!text) return;
    const prompt = text.slice(0, MAX_VISIBLE_CHARS);
    const summary = prompt.split('\n', 1)[0].replace(/\s+/g, ' ').trim();
    state.turns.push({
      id: 'claude-' + (record.uuid || state.offset), index: ++state.turnCount, kind: 'claude',
      prompt, promptAnsi: prompt, summary: summary.length > 96 ? summary.slice(0, 95) + '…' : summary,
      reply: '', replyAnsi: '', lineCount: 0, stepCount: 0,
    });
    state.visibleChars += prompt.length;
  } else if (text && state.turns.length) {
    const turn = state.turns.at(-1);
    const reply = (turn.reply ? turn.reply + '\n\n' + text : text).slice(0, MAX_VISIBLE_CHARS - turn.prompt.length);
    state.turns[state.turns.length - 1] = { ...turn, reply, replyAnsi: reply, lineCount: reply ? reply.split('\n').length : 0 };
    state.visibleChars += reply.length - turn.reply.length;
  }
  while (state.turns.length > 1 && (state.turns.length > 512 || state.visibleChars > MAX_VISIBLE_CHARS)) {
    const oldest = state.turns.shift();
    state.visibleChars -= oldest.prompt.length + oldest.reply.length;
  }
}

async function readRegistration(base, { processKey, sess, paneId }) {
  const match = /^(\d+):(\d+)$/.exec(processKey);
  if (!match) return null;
  const [, pid, start] = match;
  let handle;
  try {
    handle = await fs.open(path.join(base, 'sessions', pid + '.json'), READ_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 65536) return null;
    const record = JSON.parse(await handle.readFile('utf8'));
    if (String(record?.pid) !== pid || String(record.procStart) !== start ||
        (record.kind && record.kind !== 'interactive') || !SESSION_ID_RE.test(record.sessionId) ||
        typeof record.cwd !== 'string' || !path.isAbsolute(record.cwd)) return null;
    if (record.tmux && (typeof record.tmux !== 'string' ||
        !record.tmux.startsWith('wt-' + sess + ':') || !record.tmux.endsWith('.' + paneId))) return null;
    return record;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function findTranscript(base, registration, panePath) {
  const projects = path.join(base, 'projects');
  const filename = registration.sessionId + '.jsonl';
  const preferred = new Set([registration.cwd, panePath]
    .filter(cwd => typeof cwd === 'string' && path.isAbsolute(cwd))
    .map(cwd => path.resolve(cwd).replace(/[^a-z0-9]/gi, '-')));
  const exists = async file => (await fs.lstat(file).catch(() => null))?.isFile();
  for (const name of preferred) {
    const dir = path.join(projects, name);
    if (!(await fs.lstat(dir).catch(() => null))?.isDirectory()) continue;
    const file = path.join(dir, filename);
    if (await exists(file)) return file;
  }

  // Launch cwd can differ from the current cwd, and long project names can
  // be shortened by Claude. The registered UUID remains exact in both cases.
  let found = null;
  for (const dir of await fs.readdir(projects, { withFileTypes: true })) {
    if (!dir.isDirectory() || preferred.has(dir.name)) continue;
    const file = path.join(projects, dir.name, filename);
    if (!await exists(file)) continue;
    if (found) return null;
    found = file;
  }
  return found;
}

async function updateTranscript(file, sessionId, cache) {
  const handle = await fs.open(file, READ_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    let state = cache.get(file);
    if (!state || state.dev !== stat.dev || state.ino !== stat.ino || stat.size < state.offset ||
        (stat.size === state.offset && stat.mtimeMs !== state.mtime)) {
      state = { dev: stat.dev, ino: stat.ino, offset: 0, tail: Buffer.alloc(0), skipLine: false,
        turns: [], visibleChars: 0, turnCount: 0 };
    }
    cache.delete(file);
    while (state.offset < stat.size) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, stat.size - state.offset));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, state.offset);
      if (!bytesRead) break;
      const data = state.tail.length ? Buffer.concat([state.tail, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      state.offset += bytesRead;
      let start = 0;
      for (let end; (end = data.indexOf(10, start)) !== -1; start = end + 1) {
        if (!state.skipLine && end - start <= MAX_LINE_BYTES) {
          let record;
          try { record = JSON.parse(data.toString('utf8', start, end)); } catch { /* incomplete or malformed line */ }
          if (record) appendRecord(state, record, sessionId);
        }
        state.skipLine = false;
      }
      state.tail = data.subarray(start);
      if (state.tail.length > MAX_LINE_BYTES || state.skipLine) {
        state.tail = Buffer.alloc(0);
        state.skipLine = true;
      }
    }
    state.mtime = stat.mtimeMs;
    cache.set(file, state);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    return state.turns.length ? { threadId: sessionId, turns: state.turns.slice() } : null;
  } finally {
    await handle.close();
  }
}

function createClaudeHistoryReader({ base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  return async pane => {
    try {
      const registration = await readRegistration(base, pane);
      if (!registration) return null;
      const file = await findTranscript(base, registration, pane.panePath);
      if (!file) return null;
      if (!inFlight.has(file)) {
        inFlight.set(file, updateTranscript(file, registration.sessionId, cache).finally(() => inFlight.delete(file)));
      }
      return await inFlight.get(file);
    } catch {
      return null;
    }
  };
}

module.exports = { createClaudeHistoryReader };
