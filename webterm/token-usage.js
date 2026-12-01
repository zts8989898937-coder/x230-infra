'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { scanNativeUsage } = require('./agy-native-usage');

const HOME = os.homedir();
const DSH_PROJCACHE_DIR = path.join(HOME, '.dsh/storages/session_projcache/sessions');
const CODEX_SESSIONS_DIR = path.join(HOME, '.codex/sessions');
const CLAUDE_PROJECT_DIRS = [
  path.join(HOME, '.claude/projects'),
  path.join(HOME, '.claude-xpeach/projects')
];
const FX_CACHE_FILE = path.join(HOME, '.local/state/webterm/fx-rate.json');

const CACHE_TTL_MS = 5 * 1000;
const FX_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_USD_TO_CNY = 6.68;
const PRICING_AS_OF = '2026-11-30';

// 官方 Standard API 参考牌价快照（USD / 1M tokens，核验日期 2026-11-30）：
const PRICING = {
  'deepseek-flash-peak':   { in: 0.30,  cr: 0.006,  cw: 0.30,  out: 1.20 },
  'deepseek-flash-off':    { in: 0.15,  cr: 0.003,  cw: 0.15,  out: 0.60 },
  'deepseek-v4-pro-peak':  { in: 1.32,  cr: 0.044,  cw: 1.32,  out: 3.96 },
  'deepseek-v4-pro-off':   { in: 0.66,  cr: 0.022,  cw: 0.66,  out: 1.98 },
  'gpt-frontier':          { in: 2.00,  cr: 0.10,   cw: 2.50,  out: 10.00 },
  'claude-sonnet-5.5':     { in: 2.00,  cr: 0.10,   cw: 2.50,  cw1h: 4.00, out: 10.00 },
  'claude-opus-5.5':       { in: 4.00,  cr: 0.20,   cw: 5.00,  cw1h: 8.00, out: 20.00 },
  'claude-sonnet':         { in: 2.00,  cr: 0.10,   cw: 2.50,  cw1h: 4.00, out: 10.00 },
  'claude-opus':           { in: 4.00,  cr: 0.20,   cw: 5.00,  cw1h: 8.00, out: 20.00 },
  'gemini-4-neon':         { in: 3.00,  cr: 0.15,   cw: 3.00,  out: 15.00 },
  'gemini-4-hydrogen':     { in: 1.50,  cr: 0.075,  cw: 1.50,  out: 7.50 },
  'gemini-4-argon':        { in: 2.00,  cr: 0.10,   cw: 2.00,  out: 10.00 },
  'gemini-3.8-flash':      { in: 0.75,  cr: 0.075,  cw: 0.75,  out: 3.75 },
  'gemini-pro':            { in: 1.25,  cr: 0.31,   cw: 1.25,  out: 5.00 },
  'gemini-flash':          { in: 0.15,  cr: 0.0375, cw: 0.15,  out: 0.60 },
  'glm-5.3':               { in: 0.80,  cr: 0.08,   cw: 0.80,  out: 3.20 },
  'glm-5.3-flash':         { in: 0.15,  cr: 0.015,  cw: 0.15,  out: 0.60 }
};

const PRICE_CATALOG = [
  { vendor: 'Google', model: 'Gemini 4 Neon', key: 'gemini-4-neon', note: '主力思考模型（输出含思考 token）' },
  { vendor: 'Google', model: 'Gemini 4 Hydrogen', key: 'gemini-4-hydrogen', note: '高频执行模型（输出含思考 token）' },
  { vendor: 'Google', model: 'Gemini 4 Argon', key: 'gemini-4-argon', note: '11/30 前优惠价；12/1 起 $4 / $0.20 / $20' },
  { vendor: 'Google', model: 'Gemini 3.8 Flash', key: 'gemini-3.8-flash', note: '轻量快速模型' },
  { vendor: 'OpenAI', model: 'GPT-6.2 / 6.1 Sol', key: 'gpt-frontier', note: 'Standard 档（>272K 长上下文另计）' },
  { vendor: 'Anthropic', model: 'Claude Opus 5.5', key: 'claude-opus-5.5', note: '5m 缓存写 $5 / 1h $8（输出含思考）' },
  { vendor: 'Anthropic', model: 'Claude Sonnet 5.5', key: 'claude-sonnet-5.5', note: '5m 缓存写 $2.5 / 1h $4（输出含思考）' },
  { vendor: 'DeepSeek', model: 'V4.1 Flash（峰 / 谷）', key: 'deepseek-flash-peak', offKey: 'deepseek-flash-off', note: '谷时 50%（非工作日与非高峰时段）' },
  { vendor: 'DeepSeek', model: 'V4 Pro（峰 / 谷）', key: 'deepseek-v4-pro-peak', offKey: 'deepseek-v4-pro-off', note: '谷时 50%（非工作日与非高峰时段）' },
  { vendor: 'Z.ai', model: 'GLM-5.3 / Flash', key: 'glm-5.3', offKey: 'glm-5.3-flash', note: '订阅折算参考价' }
];

// Live FX state (USD -> CNY)
let fxState = loadDiskFx();
let fxInflight = null;

function loadDiskFx() {
  try {
    const raw = JSON.parse(fs.readFileSync(FX_CACHE_FILE, 'utf8'));
    if (raw && Number.isFinite(raw.rate) && raw.rate > 4 && raw.rate < 12) {
      return {
        rate: Number(raw.rate),
        updatedAt: raw.updatedAt || null,
        fetchedAt: Number(raw.fetchedAt) || 0,
        source: 'cache'
      };
    }
  } catch {}
  return { rate: DEFAULT_USD_TO_CNY, updatedAt: null, fetchedAt: 0, source: 'fallback' };
}

function saveDiskFx(state) {
  try {
    fs.mkdirSync(path.dirname(FX_CACHE_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(FX_CACHE_FILE, JSON.stringify({
      rate: state.rate,
      updatedAt: state.updatedAt,
      fetchedAt: state.fetchedAt
    }));
  } catch {}
}

async function refreshFxRate(force = false) {
  if (!force && fxState.fetchedAt && (Date.now() - fxState.fetchedAt) < FX_TTL_MS) {
    return fxState;
  }
  if (fxInflight) return fxInflight;
  fxInflight = (async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/USD', {
        headers: { 'User-Agent': 'webterm/1.0' },
        signal: ac.signal
      });
      if (res.ok) {
        const j = await res.json();
        const cny = j && j.rates && Number(j.rates.CNY);
        if (Number.isFinite(cny) && cny > 4 && cny < 12) {
          fxState = {
            rate: Number(cny.toFixed(4)),
            updatedAt: j.time_last_update_utc ? new Date(j.time_last_update_utc).toISOString() : new Date().toISOString(),
            fetchedAt: Date.now(),
            source: 'live'
          };
          saveDiskFx(fxState);
        }
      }
    } catch {} finally {
      clearTimeout(timer);
      fxInflight = null;
    }
    return fxState;
  })();
  return fxInflight;
}

refreshFxRate(false).catch(() => {});

// Incremental per-file caches
const dshFileCache = new Map();
const codexFileCache = new Map();
const claudeFileCache = new Map();

let cachedScan = null;
let cachedAt = 0;

function listFilesRecursive(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile() && ent.name.endsWith(ext)) {
        out.push(full);
      }
    }
  }
  return out;
}

function fileStatInfo(file) {
  try {
    const st = fs.statSync(file);
    return { sig: `${st.size}:${st.mtimeMs}`, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

function openRecord(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (stat.isFile()) return { fd, size: stat.size };
    throw new Error('usage log is not a regular file');
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

function* usageRecords(file) {
  let fd;
  try {
    const record = openRecord(file);
    fd = record.fd;
    const chunk = Buffer.allocUnsafe(256 * 1024);
    const maxLineBytes = 8 * 1024 * 1024;
    let parts = [], bytes = 0;
    for (let pos = 0; pos < record.size;) {
      const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, record.size - pos), pos);
      if (!count) break;
      pos += count;
      for (let start = 0; start < count;) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 || newline >= count ? count : newline;
        bytes += end - start;
        if (bytes > maxLineBytes) parts = [];
        else if (end > start) parts.push(Buffer.from(chunk.subarray(start, end)));
        if (end < count || pos === record.size) {
          if (parts.length) {
            let data;
            try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {}
            if (data && typeof data === 'object') yield data;
          }
          parts = [];
          bytes = 0;
        }
        start = end + 1;
      }
    }
  } catch {
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isDeepSeekPeak(isoStr) {
  if (!isoStr) return false;
  const d = new Date(isoStr);
  if (!Number.isFinite(d.getTime())) return false;
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (min >= 60 && min < 240) || (min >= 360 && min < 600);
}

function resolvePriceKey(providerGroup, model, band) {
  const m = String(model || '').toLowerCase();
  if (providerGroup === 'deepseek') {
    const isPro = m.includes('pro') || m.includes('reasoner') || m.includes('r1');
    const suffix = band === 'peak' ? 'peak' : 'off';
    return (isPro ? 'deepseek-v4-pro-' : 'deepseek-flash-') + suffix;
  }
  if (providerGroup === 'codex') return 'gpt-frontier';
  if (providerGroup === 'xpeach') {
    if (m.includes('opus-5-5') || m.includes('opus-5.5')) return 'claude-opus-5.5';
    if (m.includes('sonnet-5-5') || m.includes('sonnet-5.5')) return 'claude-sonnet-5.5';
    return m.includes('opus') ? 'claude-opus' : 'claude-sonnet';
  }
  if (providerGroup === 'glm') return m.includes('flash') ? 'glm-5.3-flash' : 'glm-5.3';
  if (providerGroup === 'agy') {
    if (m.includes('gemini-4-neon') || m.includes('orchestrator-neon')) return 'gemini-4-neon';
    if (m.includes('gemini-4-hydrogen')) return 'gemini-4-hydrogen';
    if (m.includes('gemini-4-argon') || m.includes('gemini-pro-orchestrator')) return 'gemini-4-argon';
    if (m.includes('gemini-3.8-flash')) return 'gemini-3.8-flash';
    if (m.includes('claude-opus-5-5') || m.includes('claude-opus-5.5')) return 'claude-opus-5.5';
    if (m.includes('claude-sonnet-5-5') || m.includes('claude-sonnet-5.5')) return 'claude-sonnet-5.5';
    if (m.includes('opus')) return 'claude-opus';
    if (m.includes('sonnet')) return 'claude-sonnet';
    if (m.includes('flash')) return 'gemini-flash';
    return 'gemini-pro';
  }
  return 'gpt-frontier';
}

function calcCostUsd(priceKey, t) {
  const r = PRICING[priceKey] || PRICING['gpt-frontier'];
  const cw1h = Math.max(0, Number(t.cacheWrite1h) || 0);
  const cw5m = Math.max(0, (Number(t.cacheWrite) || 0) - cw1h);
  const cw1hRate = r.cw1h || r.cw;
  return (
    (t.inputUncached * r.in +
      t.cacheRead * r.cr +
      cw5m * r.cw +
      cw1h * cw1hRate +
      t.output * r.out) / 1e6
  );
}

function calcHitRate(inputUncached, cacheRead, cacheWrite) {
  const denom = (Number(inputUncached) || 0) + (Number(cacheRead) || 0) + (Number(cacheWrite) || 0);
  if (denom <= 0) return 0;
  return Number(((Number(cacheRead) || 0) / denom * 100).toFixed(1));
}

function makeBucketSet() {
  return {
    agy: makeBucket('agy', 'Antigravity', 'subscription', 'Google AI Ultra 订阅 · 原生日志折算，非额外账单', '原生 SQLite gen_metadata + steps.metadata 时间戳（主号 + 备号，含实时 WAL 增量）；按 2026-11-30 官方标准 API 牌价折算'),
    codex: makeBucket('codex', 'Codex (OpenAI)', 'subscription', 'ChatGPT Plus 订阅 · 本地会话日志折算，非额外账单', '读取 ~/.codex/sessions；GPT-6.1/6.2-Sol 按 $2/$0.10/$10 标准牌价折算'),
    deepseek: makeBucket('deepseek', 'DeepSeek', 'payg', '官方按量 API · 峰/谷 50% 阶梯估算', '汇总 DSH / Codex / Claude Code 全部 DeepSeek 调用'),
    xpeach: makeBucket('xpeach', 'XPeach / Claude', 'payg', '中转按量直出（全量实扣以 XPeach 接口为准）', '汇总 ~/.claude 与 ~/.claude-xpeach 本地日志；全量实扣同步自 XPeach 接口'),
    glm: makeBucket('glm', 'GLM (Z.ai)', 'subscription', '订阅调用日志折算 · 参考价非实际支出', '读取 DSH zai-coding-cn 日志')
  };
}

function makeBucket(id, label, billingMode, billingDetail, note) {
  return {
    id,
    label,
    billingMode,
    billingDetail,
    note,
    inputUncached: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    totalTokens: 0,
    apiValueUsd: 0,
    unpricedTokens: 0,
    sessionSet: new Set(),
    sources: new Set(),
    models: Object.create(null),
    modelStats: Object.create(null)
  };
}

function addTokens(bucket, sourceName, sessionKey, modelName, priceKey, counts, band) {
  const iu = Math.max(0, Number(counts.inputUncached) || 0);
  const cr = Math.max(0, Number(counts.cacheRead) || 0);
  const cw = Math.max(0, Number(counts.cacheWrite) || 0);
  const cw1h = Math.max(0, Math.min(cw, Number(counts.cacheWrite1h) || 0));
  const out = Math.max(0, Number(counts.output) || 0);
  const tot = iu + cr + cw + out;
  if (tot <= 0) return;

  const costUsd = priceKey === null ? 0 : calcCostUsd(priceKey, {
    inputUncached: iu,
    cacheRead: cr,
    cacheWrite: cw,
    cacheWrite1h: cw1h,
    output: out
  });

  bucket.inputUncached += iu;
  bucket.cacheRead += cr;
  bucket.cacheWrite += cw;
  bucket.output += out;
  bucket.totalTokens += tot;
  if (priceKey === null) bucket.unpricedTokens += tot;
  else bucket.apiValueUsd += costUsd;
  bucket.sources.add(sourceName);
  if (sessionKey) bucket.sessionSet.add(sessionKey);
  bucket.models[modelName] = (bucket.models[modelName] || 0) + tot;

  let ms = bucket.modelStats[modelName];
  if (!ms) {
    ms = {
      name: modelName,
      priceKey: priceKey || null,
      peakKey: null,
      offKey: null,
      peakTokens: 0,
      offTokens: 0,
      tokens: 0,
      inputUncached: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      apiValueUsd: 0
    };
    bucket.modelStats[modelName] = ms;
  }
  ms.tokens += tot;
  ms.inputUncached += iu;
  ms.cacheRead += cr;
  ms.cacheWrite += cw;
  ms.output += out;
  ms.apiValueUsd += costUsd;
  if (priceKey) {
    ms.priceKey = priceKey;
    if (band === 'peak' || priceKey.endsWith('-peak')) {
      ms.peakKey = priceKey;
      ms.peakTokens += tot;
    } else if (band === 'off' || priceKey.endsWith('-off')) {
      ms.offKey = priceKey;
      ms.offTokens += tot;
    }
  }
}

function classifyProvider(prov, model) {
  const p = String(prov || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  if (p === 'agy') return 'agy';
  if (p.includes('deepseek') || m.includes('deepseek')) return 'deepseek';
  if (p.includes('zai') || m.includes('glm')) return 'glm';
  if (p === 'xpeach' || m.includes('claude')) return 'xpeach';
  if (m.includes('gemini')) return 'agy';
  if (p === 'codex' || m.includes('gpt')) return 'codex';
  return 'codex';
}

function parseDshFile(file) {
  const info = fileStatInfo(file);
  if (!info) return null;
  const cached = dshFileCache.get(file);
  if (cached && cached.sig === info.sig) return cached.data;

  let data;
  try {
    const { fd, size } = openRecord(file);
    try {
      if (size > 64 * 1024 * 1024) return null;
      const buffer = Buffer.allocUnsafe(size);
      const bytes = fs.readSync(fd, buffer, 0, size, 0);
      data = JSON.parse(buffer.toString('utf8', 0, bytes));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }

  const cost = data && data.record && data.record.rows &&
    data.record.rows.contextTimeline && data.record.rows.contextTimeline.val &&
    data.record.rows.contextTimeline.val.cost;
  const rows = [];
  if (cost && typeof cost === 'object') {
    for (const [prov, models] of Object.entries(cost)) {
      if (!models || typeof models !== 'object') continue;
      for (const [model, slots] of Object.entries(models)) {
        if (!slots || typeof slots !== 'object') continue;
        const group = classifyProvider(prov, model);
        for (const band of ['peak', 'off']) {
          const b = slots[band];
          if (!b || typeof b !== 'object') continue;
          const iu = Number(b.uncached) || 0;
          const cr = Number(b.cacheRead) || 0;
          const cw = Number(b.cacheWrite) || 0;
          const out = Number(b.output) || 0;
          if (iu + cr + cw + out <= 0) continue;
          rows.push({
            group,
            source: 'DSH',
            session: 'dsh:' + path.basename(file),
            model,
            band,
            tsMs: info.mtimeMs,
            inputUncached: iu,
            cacheRead: cr,
            cacheWrite: cw,
            output: out
          });
        }
      }
    }
  }
  dshFileCache.set(file, { sig: info.sig, data: rows });
  return rows;
}

function parseCodexFile(file) {
  const info = fileStatInfo(file);
  if (!info) return null;
  const cached = codexFileCache.get(file);
  if (cached && cached.sig === info.sig) return cached.data;

  let model = 'gpt-6.1-sol';
  let previous = { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0 };
  const rows = [];
  const sessKey = 'codex:' + path.basename(file);
  for (const d of usageRecords(file)) {
    if (d.type === 'turn_context' && d.payload && d.payload.model) model = d.payload.model;
    if (d.type !== 'event_msg' || !d.payload || d.payload.type !== 'token_count') continue;
    const total = d.payload.info && d.payload.info.total_token_usage;
    if (!total) continue;
    const delta = {};
    for (const k of Object.keys(previous)) {
      const current = Math.max(0, Number(total[k]) || 0);
      delta[k] = Math.max(0, current - previous[k]);
      previous[k] = current;
    }
    const cachedIn = Math.min(delta.input_tokens, delta.cached_input_tokens);
    const cacheWrite = Math.min(Math.max(0, delta.input_tokens - cachedIn), delta.cache_write_input_tokens);
    const uncached = Math.max(0, delta.input_tokens - cachedIn - cacheWrite);
    if (uncached + cachedIn + cacheWrite + delta.output_tokens <= 0) continue;
    const group = classifyProvider('codex', model);
    const band = group === 'deepseek' ? (isDeepSeekPeak(d.timestamp) ? 'peak' : 'off') : null;
    const parsedTs = d.timestamp ? Date.parse(d.timestamp) : NaN;
    rows.push({
      group,
      source: 'Codex',
      session: sessKey,
      model,
      band,
      tsMs: Number.isFinite(parsedTs) ? parsedTs : info.mtimeMs,
      inputUncached: uncached,
      cacheRead: cachedIn,
      cacheWrite,
      output: delta.output_tokens
    });
  }
  codexFileCache.set(file, { sig: info.sig, data: rows });
  return rows;
}

function parseClaudeFile(file) {
  const info = fileStatInfo(file);
  if (!info) return null;
  const cached = claudeFileCache.get(file);
  if (cached && cached.sig === info.sig) return cached.data;

  const byId = new Map();
  let anonIdx = 0;
  const sessKey = 'claude:' + path.basename(file);
  for (const d of usageRecords(file)) {
    const msg = (d.message && typeof d.message === 'object') ? d.message : d;
    const u = msg.usage;
    if (!u || typeof u !== 'object') continue;
    const model = msg.model || d.model || 'unknown';
    const iu = Number(u.input_tokens) || 0;
    const cr = Number(u.cache_read_input_tokens) || 0;
    const cw = Number(u.cache_creation_input_tokens) || 0;
    const cw1h = Number(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0;
    const out = Number(u.output_tokens) || 0;
    if (iu + cr + cw + out <= 0) continue;

    const group = classifyProvider('', model);
    const band = group === 'deepseek' ? (isDeepSeekPeak(d.timestamp) ? 'peak' : 'off') : null;
    const parsedTs = d.timestamp ? Date.parse(d.timestamp) : NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : info.mtimeMs;
    const mid = msg.id || d.uuid || (file + ':anon:' + (++anonIdx));
    const prev = byId.get(mid);
    if (!prev) {
      byId.set(mid, { mid, group, source: 'ClaudeCode', session: sessKey, model, band, tsMs, inputUncached: iu, cacheRead: cr, cacheWrite: cw, cacheWrite1h: cw1h, output: out });
    } else {
      prev.inputUncached = Math.max(prev.inputUncached, iu);
      prev.cacheRead = Math.max(prev.cacheRead, cr);
      prev.cacheWrite = Math.max(prev.cacheWrite, cw);
      prev.cacheWrite1h = Math.max(prev.cacheWrite1h, cw1h);
      prev.output = Math.max(prev.output, out);
      if (tsMs > prev.tsMs) prev.tsMs = tsMs;
    }
  }
  const rows = Array.from(byId.values());
  claudeFileCache.set(file, { sig: info.sig, data: rows });
  return rows;
}

function pruneCache(cache, activeSet) {
  if (cache.size > activeSet.size + 64) {
    for (const k of cache.keys()) {
      if (!activeSet.has(k)) cache.delete(k);
    }
  }
}

function scanAllEvents() {
  const events = [];

  // 0. Antigravity native SQLite (with exact steps.metadata timestamps)
  const native = scanNativeUsage();
  for (const r of native.records) {
    events.push({
      group: 'agy',
      source: 'Antigravity 原生',
      session: 'agy:' + r.session,
      model: r.model,
      band: null,
      tsMs: r.tsMs || null,
      inputUncached: r.inputUncached,
      cacheRead: r.cacheRead,
      cacheWrite: r.cacheWrite,
      output: r.output
    });
  }
  const nativeCoverage = {
    files: native.files,
    generations: native.records.length,
    failedFiles: native.failedFiles || 0,
    invalidRows: native.invalidRows || 0,
    legacyFiles: native.legacyFiles || 0,
    complete: !(native.failedFiles || native.invalidRows || native.legacyFiles)
  };

  // 1. DSH
  const dshFiles = listFilesRecursive(DSH_PROJCACHE_DIR, '.json');
  const dshActive = new Set(dshFiles);
  for (const file of dshFiles) {
    const rows = parseDshFile(file);
    if (!rows || !rows.length) continue;
    for (const r of rows) {
      if (r.group === 'agy' && native.records.length > 0) continue;
      events.push(r);
    }
  }
  pruneCache(dshFileCache, dshActive);

  // 2. Codex
  const codexFiles = listFilesRecursive(CODEX_SESSIONS_DIR, '.jsonl');
  const codexActive = new Set(codexFiles);
  for (const file of codexFiles) {
    const rows = parseCodexFile(file);
    if (!rows || !rows.length) continue;
    for (const r of rows) events.push(r);
  }
  pruneCache(codexFileCache, codexActive);

  // 3. Claude Code (~/.claude/projects + ~/.claude-xpeach/projects, cross-file max merge)
  const claudeFiles = [];
  for (const dir of CLAUDE_PROJECT_DIRS) {
    for (const f of listFilesRecursive(dir, '.jsonl')) claudeFiles.push(f);
  }
  const claudeActive = new Set(claudeFiles);
  const mergedClaude = new Map();
  for (const file of claudeFiles) {
    const rows = parseClaudeFile(file);
    if (!rows || !rows.length) continue;
    for (const r of rows) {
      const prev = mergedClaude.get(r.mid);
      if (!prev) {
        mergedClaude.set(r.mid, { ...r });
      } else {
        prev.inputUncached = Math.max(prev.inputUncached, r.inputUncached);
        prev.cacheRead = Math.max(prev.cacheRead, r.cacheRead);
        prev.cacheWrite = Math.max(prev.cacheWrite, r.cacheWrite);
        prev.cacheWrite1h = Math.max(prev.cacheWrite1h, r.cacheWrite1h);
        prev.output = Math.max(prev.output, r.output);
        if (r.tsMs > prev.tsMs) prev.tsMs = r.tsMs;
      }
    }
  }
  for (const r of mergedClaude.values()) events.push(r);
  pruneCache(claudeFileCache, claudeActive);

  return { events, nativeCoverage };
}

function parseMoney(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function buildPriceCatalog() {
  return PRICE_CATALOG.map((item) => {
    const p = PRICING[item.key];
    const off = item.offKey ? PRICING[item.offKey] : null;
    return {
      vendor: item.vendor,
      model: item.model,
      in: p.in,
      cr: p.cr,
      cw: p.cw,
      out: p.out,
      off: off ? { in: off.in, cr: off.cr, out: off.out } : null,
      note: item.note
    };
  });
}

function aggregateWindow(events, cutoffMs, isAllTime, xpeachBilledUsd, fx) {
  const buckets = makeBucketSet();
  for (const ev of events) {
    if (cutoffMs !== null && (!ev.tsMs || ev.tsMs < cutoffMs)) continue;
    const priceKey = resolvePriceKey(ev.group, ev.model, ev.band);
    addTokens(buckets[ev.group], ev.source, ev.session, ev.model, priceKey, ev, ev.band);
  }

  let totalTokens = 0;
  let totalInputUncached = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalOutput = 0;
  let totalApiValueUsd = 0;
  let subscriptionApiValueUsd = 0;
  let paygApiValueUsd = 0;
  let totalPaygSpentUsd = 0;

  const order = ['agy', 'codex', 'xpeach', 'deepseek', 'glm'];
  const byProvider = order.map((id) => {
    const b = buckets[id];
    const apiListUsd = b.apiValueUsd;
    let paygUsd = 0;
    let paygSource = 'subscription';
    if (id === 'xpeach') {
      if (isAllTime && xpeachBilledUsd !== null) {
        paygUsd = xpeachBilledUsd;
        paygSource = 'api_billed';
      } else {
        paygUsd = apiListUsd;
        paygSource = 'estimated_window';
      }
    } else if (id === 'deepseek') {
      paygUsd = apiListUsd;
      paygSource = 'estimated_peak_off';
    }

    totalTokens += b.totalTokens;
    totalInputUncached += b.inputUncached;
    totalCacheRead += b.cacheRead;
    totalCacheWrite += b.cacheWrite;
    totalOutput += b.output;
    totalApiValueUsd += apiListUsd;
    if (b.billingMode === 'subscription') subscriptionApiValueUsd += apiListUsd;
    else paygApiValueUsd += apiListUsd;
    totalPaygSpentUsd += paygUsd;

    const models = Object.values(b.modelStats)
      .sort((a, c) => (c.apiValueUsd - a.apiValueUsd) || (c.tokens - a.tokens))
      .map((m) => {
        const isTieredBand = !!(m.peakKey || m.offKey);
        const peakKey = m.peakKey || (m.offKey ? m.offKey.replace(/-off$/, '-peak') : null);
        const offKey = m.offKey || (m.peakKey ? m.peakKey.replace(/-peak$/, '-off') : null);
        const primaryRate = isTieredBand
          ? (PRICING[peakKey] || PRICING[m.priceKey])
          : (m.priceKey ? PRICING[m.priceKey] : null);
        const offRate = isTieredBand && offKey && PRICING[offKey] ? PRICING[offKey] : null;
        const bandTotal = m.peakTokens + m.offTokens;
        const peakPct = bandTotal > 0 ? Number((m.peakTokens / bandTotal * 100).toFixed(0)) : null;

        return {
          name: m.name,
          priceKey: m.priceKey,
          tokens: m.tokens,
          inputUncached: m.inputUncached,
          cacheRead: m.cacheRead,
          cacheWrite: m.cacheWrite,
          output: m.output,
          cacheHitRate: calcHitRate(m.inputUncached, m.cacheRead, m.cacheWrite),
          peakPct,
          apiValueUsd: Number(m.apiValueUsd.toFixed(2)),
          apiValueCny: Number((m.apiValueUsd * fx).toFixed(2)),
          unitPrice: primaryRate ? { in: primaryRate.in, cr: primaryRate.cr, cw: primaryRate.cw, out: primaryRate.out } : null,
          unitPriceOff: offRate ? { in: offRate.in, cr: offRate.cr, cw: offRate.cw, out: offRate.out } : null
        };
      });

    const topModels = Object.entries(b.models)
      .sort((a, c) => c[1] - a[1])
      .slice(0, 3)
      .map(([name, tokens]) => ({ name, tokens }));

    return {
      id: b.id,
      label: b.label,
      billingMode: b.billingMode,
      billingDetail: b.billingDetail,
      note: b.note,
      totalTokens: b.totalTokens,
      unpricedTokens: b.unpricedTokens,
      inputUncached: b.inputUncached,
      cacheRead: b.cacheRead,
      cacheWrite: b.cacheWrite,
      output: b.output,
      cacheHitRate: calcHitRate(b.inputUncached, b.cacheRead, b.cacheWrite),
      sessions: b.sessionSet.size,
      sources: Array.from(b.sources),
      topModels,
      models,
      apiValueUsd: b.unpricedTokens === b.totalTokens && b.totalTokens > 0 ? null : Number(apiListUsd.toFixed(2)),
      apiValueCny: Number((apiListUsd * fx).toFixed(2)),
      paygSpentUsd: Number(paygUsd.toFixed(2)),
      paygSpentCny: Number((paygUsd * fx).toFixed(2)),
      paygSource
    };
  });

  const estimatedPaygUsd = Number(
    byProvider
      .filter((p) => p.billingMode === 'payg' && p.paygSource !== 'api_billed')
      .reduce((n, p) => n + p.paygSpentUsd, 0)
      .toFixed(2)
  );

  return {
    totalTokens,
    unpricedTokens: byProvider.reduce((n, p) => n + p.unpricedTokens, 0),
    cacheHitRate: calcHitRate(totalInputUncached, totalCacheRead, totalCacheWrite),
    breakdown: {
      inputUncached: totalInputUncached,
      cacheRead: totalCacheRead,
      cacheWrite: totalCacheWrite,
      output: totalOutput
    },
    apiValueUsd: Number(totalApiValueUsd.toFixed(2)),
    apiValueCny: Number((totalApiValueUsd * fx).toFixed(2)),
    subscriptionApiValueUsd: Number(subscriptionApiValueUsd.toFixed(2)),
    subscriptionApiValueCny: Number((subscriptionApiValueUsd * fx).toFixed(2)),
    paygApiValueUsd: Number(paygApiValueUsd.toFixed(2)),
    paygApiValueCny: Number((paygApiValueUsd * fx).toFixed(2)),
    paygSpentUsd: Number(totalPaygSpentUsd.toFixed(2)),
    paygSpentCny: Number((totalPaygSpentUsd * fx).toFixed(2)),
    confirmedBilledUsd: isAllTime ? xpeachBilledUsd : null,
    estimatedPaygUsd,
    byProvider: isAllTime ? byProvider : byProvider.filter((p) => p.totalTokens > 0)
  };
}

function finalizeUsage(scan, providers) {
  const fx = fxState.rate || DEFAULT_USD_TO_CNY;
  const xpeachLive = Array.isArray(providers) ? providers.find((p) => p && p.id === 'xpeach') : null;
  const dsLive = Array.isArray(providers) ? providers.find((p) => p && p.id === 'deepseek') : null;
  const xpeachRaw = xpeachLive ? (xpeachLive.usedUsd ?? xpeachLive.usedText) : null;
  const xpeachBilledUsd = parseMoney(xpeachRaw);
  const dsRaw = dsLive ? (dsLive.balanceNum ?? dsLive.balanceCny ?? dsLive.balance) : null;
  const dsRemainingCny = parseMoney(dsRaw);

  // Beijing natural-day boundaries
  const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const todayStartMs = Date.parse(`${todayStr}T00:00:00+08:00`);
  const weekStartMs = todayStartMs - 6 * 86400000;

  const winAll = aggregateWindow(scan.events, null, true, xpeachBilledUsd, fx);
  const win7d = aggregateWindow(scan.events, weekStartMs, false, xpeachBilledUsd, fx);
  const winToday = aggregateWindow(scan.events, todayStartMs, false, xpeachBilledUsd, fx);

  return {
    scannedAt: new Date(cachedAt || Date.now()).toISOString(),
    todayDate: todayStr,
    fxUsdToCny: Number(fx.toFixed(4)),
    fxSource: fxState.source,
    fxUpdatedAt: fxState.updatedAt,
    ...winAll,
    deepseekRemainingCny: dsRemainingCny !== null ? Number(dsRemainingCny.toFixed(2)) : null,
    xpeachBilledUsd: xpeachBilledUsd !== null ? Number(xpeachBilledUsd.toFixed(2)) : null,
    nativeAntigravity: scan.nativeCoverage,
    nativePricing: {
      asOf: PRICING_AS_OF,
      basis: 'Standard API 参考价快照；非历史账单',
      source: 'https://aistudio.google.com/docs/pricing',
      openaiSource: 'https://openai.com/api/pricing/',
      claudeSource: 'https://platform.claude.com/docs/en/about-claude/pricing',
      deepseekSource: 'https://api-docs.deepseek.com/quick_start/pricing',
      note: '按非缓存输入 / 缓存命中 / 缓存写入 / 输出分别计价；Gemini 4 与 Claude 5.5 输出价已含思考 token；不含工具与缓存存储费'
    },
    priceCatalog: buildPriceCatalog(),
    windows: {
      today: winToday,
      '7d': win7d,
      all: winAll
    },
    methodology: `Token 统计自本机 Antigravity 原生库（主号 + 备号，精确到单次生成时间戳，含实时 WAL 增量）/ Codex / Claude Code（~/.claude 与 ~/.claude-xpeach）/ DSH；今日与近 7 天按北京时间自然日切分（今日从 ${todayStr} 00:00 起）；DeepSeek 按峰/谷官方阶梯价估算，XPeach 全量实扣同步自余额接口（今日/7天窗口按日志牌价估算）；订阅模型按 2026-11-30 官方标准 API 牌价折算参考价值，不代表实际账单；汇率采用${fxState.source === 'live' ? '实时' : '缓存'}参考汇率 1 USD = ${fx.toFixed(4)} CNY。`
  };
}

function getTokenUsage({ providers = null, force = false } = {}) {
  const now = Date.now();
  if (!fxState.fetchedAt || (now - fxState.fetchedAt) >= FX_TTL_MS) {
    refreshFxRate(false).catch(() => {});
  }
  const ttl = force ? 0 : CACHE_TTL_MS;
  if (!cachedScan || (now - cachedAt) >= ttl) {
    cachedScan = scanAllEvents();
    cachedAt = Date.now();
  }
  return finalizeUsage(cachedScan, providers);
}

module.exports = { getTokenUsage, refreshFxRate, PRICING };
