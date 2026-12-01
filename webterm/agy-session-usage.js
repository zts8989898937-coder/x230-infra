'use strict';

const fs = require('node:fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('node:fs').constants;
const path = require('node:path');
const os = require('node:os');
const { fileURLToPath } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const LOCK_NAME = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.lock$/;

function extractUserRequest(content) {
  const text = String(content || '');
  const m = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return m ? m[1] : text;
}

function normalizePrompt(prompt) {
  return extractUserRequest(prompt).normalize('NFC')
    .replace(/(\p{Script=Han})[ \t]*\r?\n[ \t]*(?=\p{Script=Han})/gu, '$1')
    .replace(/\s+/gu, ' ').trim();
}

function compactPrompt(prompt) {
  return normalizePrompt(prompt).replace(/\s+/gu, '');
}

function promptsMatchVisible(recordedPrompts, visiblePrompts) {
  if (!visiblePrompts.length || visiblePrompts.length > recordedPrompts.length) return false;
  const tail = recordedPrompts.slice(-visiblePrompts.length);
  return tail.every((prompt, i) => {
    if (!prompt || !visiblePrompts[i]) return false;
    return prompt === visiblePrompts[i] || compactPrompt(prompt) === compactPrompt(visiblePrompts[i]);
  });
}

function parseTranscript(text) {
  const prompts = new Map(), calls = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const {step_index: index, type, source, status} = row;
    if (status !== 'DONE') continue;
    if (type === 'USER_INPUT' && source === 'USER_EXPLICIT') {
      if (!Number.isSafeInteger(index) || index < 0 || typeof row.content !== 'string') return null;
      const prompt = row.truncated_fields?.includes('content') ? '' : normalizePrompt(row.content);
      if (prompts.has(index) && prompts.get(index) !== prompt) return null;
      prompts.set(index, prompt);
    } else if (type === 'PLANNER_RESPONSE' && source === 'MODEL') {
      // The transcript's input field excludes cache reads. This schema does not
      // report separate cache writes; a nonzero write needs a different reader.
      const counts = [row.input_tokens, row.cache_read_tokens, row.output_tokens];
      if (row.cache_write_tokens || ![index, ...counts].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
      const previous = calls.get(index);
      if (previous && previous.some((n, i) => n !== counts[i])) return null;
      calls.set(index, counts);
    }
  }
  const orderedPrompts = [...prompts].sort(([a], [b]) => a - b).map(([, prompt]) => prompt);
  let uncachedInputTokens = 0, cachedInputTokens = 0, outputTokens = 0;
  for (const [fresh, cached, output] of calls.values()) {
    uncachedInputTokens += fresh;
    cachedInputTokens += cached;
    outputTokens += output;
  }
  const inputTokens = uncachedInputTokens + cachedInputTokens;
  const totalTokens = inputTokens + outputTokens;
  let usage = null;
  if (totalTokens > 0 && Number.isSafeInteger(totalTokens)) {
    usage = {
      totalTokens, inputTokens, cachedInputTokens, uncachedInputTokens, outputTokens,
      cacheHitRate: inputTokens ? (cachedInputTokens / inputTokens) * 100 : null
    };
    const lastIndex = [...calls.keys()].reduce((max, index) => Math.max(max, index), -1);
    const last = calls.get(lastIndex);
    const lastInputTokens = last[0] + last[1];
    if (lastInputTokens) Object.assign(usage, {lastInputTokens, lastCacheHitRate: (last[1] / lastInputTokens) * 100});
  }
  return {prompts: orderedPrompts, usage};
}

function matchesWorkspace(root, id, panePath) {
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'), {readOnly: true});
  try {
    const row = db.prepare(
      'SELECT workspace_uris, parent_conversation_id, nesting_depth, killed FROM conversation_summaries WHERE conversation_id = ?'
    ).get(id);
    if (!row) return null;
    if (row.parent_conversation_id !== '' || row.nesting_depth !== 0 || row.killed) return false;
    return JSON.parse(row.workspace_uris).some(uri => path.resolve(fileURLToPath(uri)) === path.resolve(panePath));
  } finally {
    db.close();
  }
}

// /proc/locks identifies the holder even when ptrace restrictions block access
// to a sibling process's fd directory. Linux encodes major/minor in stat.dev.
function lockKey({dev, ino}) {
  const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n);
  const minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  return major + ':' + minor + ':' + ino;
}

function createAgySessionUsageReader({procRoot = '/proc', home = os.homedir()} = {}) {
  const accountDir = path.join(home, '.local', 'state', 'agy-accounts');
  const rootFor = base => path.join(base, '.gemini', 'antigravity-cli');
  const presenceCache = new Map();
  const cache = new Map();
  const pending = new Map();

  async function readStat(pid) {
    const content = await fs.readFile(path.join(procRoot, pid, 'stat'), 'utf8');
    const start = content.indexOf('('), end = content.lastIndexOf(')');
    const fields = content.slice(end + 2).split(' ');
    return {comm: content.slice(start + 1, end), foreground: fields[5], started: fields[19]};
  }

  async function foreground(panePid) {
    const pane = await readStat(panePid);
    if (!/^[1-9]\d*$/.test(pane.foreground)) return null;
    const proc = pane.foreground === panePid ? pane : await readStat(pane.foreground);
    if (proc.comm !== 'agy' || !/^\d+$/.test(proc.started || '')) return null;
    return {pid: pane.foreground, started: proc.started};
  }

  async function ownedLocks(pid) {
    const text = await fs.readFile(path.join(procRoot, 'locks'), 'utf8');
    const keys = [];
    for (const line of text.split('\n')) {
      const [, type, advisory, mode, owner, device, start, end] = line.trim().split(/\s+/);
      if (type !== 'FLOCK' || advisory !== 'ADVISORY' || mode !== 'WRITE' ||
          owner !== pid || start !== '0' || end !== 'EOF') continue;
      const [major, minor, inode] = device.split(':');
      keys.push(BigInt('0x' + major) + ':' + BigInt('0x' + minor) + ':' + BigInt(inode));
    }
    return keys.sort();
  }

  async function presenceIndex(root) {
    const dir = path.join(root, 'presence');
    const stat = await fs.stat(dir, {bigint: true});
    const signature = [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
    const cached = presenceCache.get(dir);
    if (cached?.signature === signature) return cached.entries;
    const entries = new Map();
    const names = (await fs.readdir(dir)).filter(name => LOCK_NAME.test(name));
    // Bound concurrent filesystem requests when opening a large presence directory.
    for (let offset = 0; offset < names.length; offset += 32) {
      await Promise.all(names.slice(offset, offset + 32).map(async name => {
        const stat = await fs.lstat(path.join(dir, name), {bigint: true}).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (stat?.isFile()) entries.set(lockKey(stat), {root, id: name.slice(0, -5)});
      }));
    }
    presenceCache.set(dir, {signature, entries});
    return entries;
  }

  async function lockCandidates(keys) {
    const accounts = await fs.readdir(accountDir, {withFileTypes: true}).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const roots = [rootFor(home), ...accounts.filter(entry => entry.isDirectory()).map(entry => rootFor(path.join(accountDir, entry.name)))];
    const indexes = await Promise.all(roots.map(root => presenceIndex(root).catch(error => {
      if (error.code === 'ENOENT') return new Map();
      throw error;
    })));
    const matches = new Map();
    for (const index of indexes) {
      for (const key of keys) {
        const entry = index.get(key);
        if (entry) matches.set(path.join(entry.root, entry.id), entry);
      }
    }
    return matches.values();
  }

  async function readTranscript(file) {
    const handle = await fs.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const signature = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      const stat = await handle.stat({bigint: true});
      if (!stat.isFile() || stat.size > MAX_TRANSCRIPT_BYTES) return null;
      const key = signature(stat);
      const prior = cache.get(file);
      if (prior?.key === key) return prior.result;
      const bytes = Buffer.alloc(Number(stat.size));
      for (let offset = 0; offset < bytes.length;) {
        const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      if (key !== signature(await handle.stat({bigint: true}))) return null;
      // AGY rewrites the export. Only consume a complete, stable snapshot.
      const result = bytes.at(-1) === 10 ? parseTranscript(bytes.toString('utf8')) : null;
      if (cache.size >= 24) cache.delete(cache.keys().next().value);
      cache.set(file, {key, result});
      return result;
    } finally { await handle.close(); }
  }

  function snapshot(file) {
    if (!pending.has(file)) {
      pending.set(file, readTranscript(file).catch(() => null).finally(() => pending.delete(file)));
    }
    return pending.get(file);
  }

  return async function read({panePid, panePath, turns}) {
    if (!/^[1-9]\d*$/.test(panePid) || !path.isAbsolute(panePath || '')) return null;
    const visible = turns.filter(turn => turn.kind === 'agy').slice(-3).map(turn => normalizePrompt(turn.prompt));
    if (!visible.length || visible.some(prompt => !prompt)) return null;
    try {
      const owner = await foreground(panePid);
      if (!owner) return null;
      const keys = await ownedLocks(owner.pid);
      if (!keys.length) return null;
      const matches = [];
      for (const {root, id} of await lockCandidates(keys)) {
        const inWorkspace = matchesWorkspace(root, id, panePath);
        if (inWorkspace === false) continue;
        if (inWorkspace === null) return null;
        const file = path.join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
        const data = await snapshot(file);
        if (!data) return null;
        if (promptsMatchVisible(data.prompts, visible)) {
          matches.push(data.usage);
        }
      }
      if (matches.length !== 1 || !matches[0]) return null;
      const [currentOwner, currentKeys] = await Promise.all([foreground(panePid), ownedLocks(owner.pid)]);
      if (currentOwner?.pid !== owner.pid || currentOwner.started !== owner.started ||
          currentKeys.join(',') !== keys.join(',')) return null;
      return matches[0];
    } catch { return null; }
  };
}

module.exports = { createAgySessionUsageReader };
