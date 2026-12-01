'use strict';
// Local schema-v1 generation metadata only. Never read step transcripts.
// Field tags checked against the installed agy Go protobuf descriptors.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

const dbFileCache = new Map();

function decode(bytes) {
  const b = Buffer.from(bytes), fields = new Map();
  let at = 0;
  function varint() {
    let n = 0n, shift = 0n;
    for (let i = 0; i < 10 && at < b.length; i++) {
      const v = b[at++]; n |= BigInt(v & 127) << shift;
      if (!(v & 128)) return n;
      shift += 7n;
    }
    throw Error('Invalid varint');
  }
  while (at < b.length) {
    const tag = varint(), number = Number(tag >> 3n), wire = Number(tag & 7n);
    if (!number) throw Error('Invalid field');
    let value;
    if (wire === 0) value = Number(varint());
    else if (wire === 2) {
      const len = Number(varint());
      if (!Number.isSafeInteger(len) || len > b.length - at) throw Error('Invalid length');
      value = b.subarray(at, at + len); at += len;
    } else if (wire === 1 || wire === 5) {
      const len = wire === 1 ? 8 : 4;
      if (at + len > b.length) throw Error('Truncated field');
      value = b.subarray(at, at + len); at += len;
    } else throw Error('Unsupported wire type');
    if (!fields.has(number)) fields.set(number, []);
    fields.get(number).push(value);
  }
  return fields;
}
const first = (f, n) => (f.get(n) || [])[0];
const text = x => Buffer.isBuffer(x) ? x.toString('utf8') : '';
const count = x => Number.isSafeInteger(x) && x >= 0 ? x : 0;
function generation(data) {
  const chatBytes = first(decode(data), 1);
  if (!chatBytes) return null;
  const chat = decode(chatBytes), usageBytes = first(chat, 4);
  if (!usageBytes) return null;
  const u = decode(usageBytes);
  const inputUncached = count(first(u, 2)), cacheWrite = count(first(u, 4)), cacheRead = count(first(u, 5));
  // Output field 3 includes reasoning. The optional 9/10 split must not be added again.
  const output = first(u, 3) === undefined ? count(first(u, 9)) + count(first(u, 10)) : count(first(u, 3));
  if (inputUncached + cacheWrite + cacheRead + output === 0) return null;
  const raw = text(first(chat, 19));
  const display = text(first(chat, 21));
  const model = [raw, display].find(m => /gemini|claude|gpt/i.test(m)) || 'unknown-native-model';
  return { model, inputUncached, cacheRead, cacheWrite, output, responseId: text(first(u, 11)) };
}

function defaultConversationRoots(homeDir = os.homedir()) {
  const apps = ['antigravity-cli', 'antigravity', 'antigravity-ide'];
  const roots = [];
  const seenRoots = new Set();
  const pushRoot = (dir) => {
    const resolved = path.resolve(dir);
    if (seenRoots.has(resolved)) return;
    seenRoots.add(resolved);
    roots.push(resolved);
  };
  for (const app of apps) {
    pushRoot(path.join(homeDir, '.gemini', app, 'conversations'));
  }
  const accountsDir = path.join(homeDir, '.local/state/agy-accounts');
  try {
    for (const ent of fs.readdirSync(accountsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      for (const app of apps) {
        pushRoot(path.join(accountsDir, ent.name, '.gemini', app, 'conversations'));
      }
    }
  } catch {}
  return roots;
}

function statSignature(fullPath) {
  let st;
  try { st = fs.statSync(fullPath); } catch { return null; }
  let walSig = '0:0';
  try {
    const wst = fs.statSync(fullPath + '-wal');
    walSig = `${wst.size}:${wst.mtimeMs}`;
  } catch {}
  return `${st.size}:${st.mtimeMs}|${walSig}`;
}

function extractStepTimestamps(db) {
  const byResponseId = new Map();
  let maxTsMs = 0;
  try {
    for (const row of db.prepare('SELECT metadata FROM steps WHERE metadata IS NOT NULL').iterate()) {
      try {
        const f = decode(row.metadata);
        const tBuf = first(f, 1);
        if (!tBuf) continue;
        const sec = first(decode(tBuf), 1);
        if (!Number.isSafeInteger(sec) || sec < 1700000000 || sec > 2000000000) continue;
        const tsMs = sec * 1000;
        if (tsMs > maxTsMs) maxTsMs = tsMs;
        const uBuf = first(f, 9);
        if (!uBuf) continue;
        const uf = decode(uBuf);
        const rid = text(first(uf, 11)) || text(first(uf, 7));
        if (rid && !byResponseId.has(rid)) byResponseId.set(rid, tsMs);
      } catch {}
    }
  } catch {}
  return { byResponseId, maxTsMs };
}

function readSingleDb(fullPath, sessionName) {
  const sig = statSignature(fullPath);
  if (!sig) return { failed: true, invalidRows: 0, records: [] };
  const cached = dbFileCache.get(fullPath);
  if (cached && cached.sig === sig) return cached.data;

  const records = [];
  let invalidRows = 0;
  let failed = false;
  let db;
  try {
    db = new DatabaseSync(fullPath, { readOnly: true });
    if (db.prepare('PRAGMA user_version').get().user_version !== 1) throw Error('Unknown schema');
    const { byResponseId, maxTsMs } = extractStepTimestamps(db);
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').iterate()) {
      try {
        const r = generation(row.data);
        if (!r) continue;
        const tsMs = (r.responseId && byResponseId.get(r.responseId)) || maxTsMs || null;
        records.push({ ...r, idx: row.idx, session: sessionName, tsMs });
      } catch {
        invalidRows++;
      }
    }
  } catch {
    failed = true;
  } finally {
    if (db) db.close();
  }

  const data = { failed, invalidRows, records };
  // Never permanently cache transient lock failures
  if (!failed) dbFileCache.set(fullPath, { sig, data });
  return data;
}

function scanNativeUsage(roots = defaultConversationRoots()) {
  const records = [], seen = new Set();
  const activePaths = new Set();
  let files = 0, failedFiles = 0, invalidRows = 0, legacyFiles = 0;
  for (const root of roots) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      if (name.endsWith('.pb')) { legacyFiles++; continue; }
      if (!name.endsWith('.db')) continue;
      files++;
      const fullPath = path.join(root, name);
      activePaths.add(fullPath);
      const res = readSingleDb(fullPath, name.slice(0, -3));
      if (res.failed) {
        failedFiles++;
        continue;
      }
      invalidRows += res.invalidRows;
      for (const r of res.records) {
        const key = r.responseId ? 'response:' + r.responseId : fullPath + ':' + r.idx;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(r);
      }
    }
  }
  if (roots.length > 0 && dbFileCache.size > activePaths.size + 64) {
    for (const k of dbFileCache.keys()) {
      if (!activePaths.has(k)) dbFileCache.delete(k);
    }
  }
  return { records, files, failedFiles, invalidRows, legacyFiles };
}
module.exports = { scanNativeUsage, defaultConversationRoots };
