import { buildRubric, buildMessages, parseVerdicts, buildJevRequest, parseJevAnswer, JEV_MODEL, isJev } from './src/prompt.js';

// Static import: dynamic import() is not allowed in extension service workers. audit.js only
// opens IndexedDB when a function is called, so importing it costs nothing at cold start.
import * as auditMod from './src/audit.js';
const audit = () => Promise.resolve(auditMod);

const DEFAULT_MODEL = JEV_MODEL;
const CACHE_KEY = 'vcache', CACHE_MAX = 5000;

// One-time migration: earlier builds saved mistral/deepseek as the default model.
// Lazy (was a top-level storage read on every worker cold start); runs once per
// worker lifetime, awaited before the first config read so it keeps working.
const LEGACY_MODELS = new Set(['mistralai/mistral-small-3.2-24b-instruct', 'deepseek/deepseek-v4-flash']);
let _migrated = false;
async function ensureMigrated() {
  if (_migrated) return;
  _migrated = true;
  try {
    const { model } = await chrome.storage.local.get('model');
    if (LEGACY_MODELS.has(model)) await chrome.storage.local.set({ model: DEFAULT_MODEL });
  } catch { /* fail open */ }
}

// Config cache: classify used to re-read chrome.storage on every call (many per
// scroll session). Cached in memory, invalidated via storage.onChanged.
const CFG_KEYS = ['meshKey', 'model', 'useNano', 'enabled', 'goals'];
let cfgCacheP = null; // single-flight promise so concurrent classifies share one read
function getCfg() {
  if (!cfgCacheP) {
    cfgCacheP = (async () => {
      await ensureMigrated();
      return chrome.storage.local.get(CFG_KEYS);
    })();
  }
  return cfgCacheP;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // Verdicts depend on the user's goals: drop cached verdicts and the nano session when they change.
  if ('goals' in changes) {
    clearTimeout(cacheSaveTimer);
    cache = null; cacheDirty = false;
    chrome.storage.local.remove(CACHE_KEY);
    dropNanoSession(null);
  }
  if (!cfgCacheP) return;
  cfgCacheP.then((cfg) => {
    for (const k of CFG_KEYS) {
      if (k in changes) {
        if (changes[k].newValue === undefined) delete cfg[k];
        else cfg[k] = changes[k].newValue;
      }
    }
  });
});

// Verdict cache. On-disk encoding is compact tuples [verdictIdx, reason, model]
// instead of {verdict, reason, model} objects (~40% smaller at 5000 entries).
// Legacy object-form entries still decode, so pre-existing caches keep working.
const _V2I = { hide: 0, keep: 1, borderline: 2 };
const _I2V = ['hide', 'keep', 'borderline'];
const decodeCacheVal = (v) => Array.isArray(v)
  ? { verdict: _I2V[v[0]] || 'borderline', reason: v[1] || '', ...(v[2] == null ? {} : { model: v[2] }) }
  : v;
const encodeCacheVal = (v) => [_V2I[v.verdict] ?? 2, v.reason || '', v.model == null ? null : v.model];

let cache = null; // "platform:id" -> {verdict, reason, model?}
let cacheDirty = false; // skip save entirely when nothing changed
let cacheSaveTimer = null;

async function loadCache() {
  if (!cache) {
    cache = new Map();
    const raw = (await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY] || {};
    for (const k of Object.keys(raw)) cache.set(k, decodeCacheVal(raw[k]));
    // Trim oversized legacy payloads at load so we never re-save them whole.
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    cacheDirty = false;
  }
  return cache;
}
function cacheSet(k, v) {
  cache.delete(k); // refresh insertion order: Map evicts oldest-first
  cache.set(k, v);
  // Cheap eviction at insert (O(1) amortized) instead of a save-time scan.
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  cacheDirty = true;
}
async function saveCache() {
  if (!cache || !cacheDirty) return; // no redundant full-object rewrites
  cacheDirty = false;
  const obj = {};
  for (const [k, v] of cache) obj[k] = encodeCacheVal(v);
  await chrome.storage.local.set({ [CACHE_KEY]: obj });
}
function scheduleSaveCache() {
  clearTimeout(cacheSaveTimer);
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    saveCache().catch(() => {});
  }, 1500);
}

// Dedupes concurrent classify() calls for the same item (multiple tabs / scroll
// batches racing while a request is already running). Key includes the requesting
// model so a model switch can't serve stale-model verdicts. Promises never reject
// (null = miss) so joiners can't throw and owners always clean up.
const inflight = new Map(); // "model|platform:id" -> Promise<verdict|null>

async function callMesh(items, cfg) {
  if (isJev(cfg.model || DEFAULT_MODEL)) return callJev(items, cfg);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch('https://api.meshapi.ai/v1/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + cfg.meshKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model || DEFAULT_MODEL, messages: buildMessages(items, cfg.goals), temperature: 0, max_tokens: 800, ...(/deepseek/.test(cfg.model || DEFAULT_MODEL) ? { reasoning_effort: 'none' } : {}) }),
    });
    if (!r.ok) throw new Error('mesh ' + r.status);
    const j = await r.json();
    const v = parseVerdicts(j.choices?.[0]?.message?.content);
    if (!v) throw new Error('unparseable reply');
    return { verdicts: v, model: cfg.model || DEFAULT_MODEL };
  } finally { clearTimeout(timer); }
}

async function callJev(items, cfg) {
  const model = cfg.model || DEFAULT_MODEL;
  const verdicts = {};
  let next = 0, successes = 0;
  async function request(item) {
    // Built once per item, not per attempt: retries resend identical bytes.
    const body = JSON.stringify(buildJevRequest(item, model, cfg.goals));
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, 8000);
      try {
        let r;
        try {
          r = await fetch('https://api.meshapi.ai/v1/evaluate', {
            method: 'POST', signal: ctl.signal,
            headers: { Authorization: 'Bearer ' + cfg.meshKey, 'Content-Type': 'application/json' },
            body,
          });
        } catch (e) {
          e.retryable = true;
          throw e;
        }
        if (!r.ok) {
          const e = new Error('mesh ' + r.status);
          e.status = r.status;
          throw e;
        }
        const v = parseJevAnswer(await r.json());
        if (!v) throw new Error('unparseable reply');
        return v;
      } catch (e) {
        const retryable = !timedOut && attempt === 0 && (e.retryable || e.status === 429 || e.status >= 500);
        if (!retryable) throw e;
        await new Promise((resolve) => setTimeout(resolve, 150));
      } finally { clearTimeout(timer); }
    }
  }
  async function worker() {
    while (next < items.length) {
      const item = items[next++];
      try {
        const v = await request(item);
        verdicts[item.id] = v;
        successes++;
      } catch { /* omit failed items */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, items.length) }, worker));
  if (!successes) throw new Error('all Jev requests failed');
  return { verdicts, model };
}

// Nano fallback: one shared session (the system prompt only changes with the
// goals setting, which resets the session) instead of a create+destroy per call. Serialized through a
// tail promise because a session handles one prompt at a time; dropped and
// recreated on error so a poisoned session can't stick.
let nanoSessP = null;
let nanoTail = Promise.resolve();
function getNanoSession() {
  if (!nanoSessP) {
    nanoSessP = (async () => {
      if (typeof LanguageModel === 'undefined') throw new Error('nano unavailable');
      if ((await LanguageModel.availability()) !== 'available') throw new Error('nano not ready');
      return LanguageModel.create({ initialPrompts: [{ role: 'system', content: buildRubric((await getCfg()).goals) }] });
    })();
    nanoSessP.catch(() => { nanoSessP = null; });
  }
  return nanoSessP;
}
function dropNanoSession(s) {
  if (nanoSessP) {
    nanoSessP = null;
    try { s?.destroy?.(); } catch { /* ignore */ }
  }
}
async function callNano(items, goals) {
  const input = buildMessages(items, goals)[1].content; // per-call input; system part lives in the shared session
  const prev = nanoTail;
  let release;
  nanoTail = new Promise((r) => { release = r; });
  await prev.catch(() => {});
  try {
    const s = await getNanoSession();
    let text;
    try {
      text = await s.prompt(input);
    } catch (e) { dropNanoSession(s); throw e; }
    const v = parseVerdicts(text);
    if (!v) { dropNanoSession(s); throw new Error('nano unparseable'); }
    return { verdicts: v, model: 'gemini-nano' };
  } finally { release(); }
}

async function classify(items) {
  const cfg = await getCfg();
  if (cfg.enabled === false) return { ok: true, verdicts: {}, model: 'off' };
  const model = cfg.model || DEFAULT_MODEL;
  const c = await loadCache();
  const out = {}, fresh = [], joined = [];
  const seen = new Set();
  for (const it of items) {
    const ck = it.platform + ':' + it.id;
    const hit = c.get(ck);
    if (hit && (hit.reason === 'user-shown' || hit.model === model)) { out[it.id] = hit; continue; }
    if (seen.has(ck)) continue; // duplicate ids within one batch
    seen.add(ck);
    const ik = model + '|' + ck;
    const p = inflight.get(ik);
    if (p) joined.push([it, ck, p]);
    else fresh.push([it, ck, ik]);
  }
  // Join requests that are already running instead of duplicating them.
  for (const [it, ck, p] of joined) {
    const v = await p;
    if (v) out[it.id] = v;
    else fresh.push([it, ck, model + '|' + ck]);
  }
  if (fresh.length) {
    // Register placeholders BEFORE awaiting so concurrent classify() calls join.
    const owned = new Map(); // inflightKey -> resolve
    for (const [, , ik] of fresh) {
      let resolve;
      const p = new Promise((r) => { resolve = r; });
      owned.set(ik, resolve);
      inflight.set(ik, p);
    }
    try {
      let res = null, err = null;
      if (cfg.meshKey) { try { res = await callMesh(fresh.map(([it]) => it), cfg); } catch (e) { err = e; } }
      if (!res && cfg.useNano !== false) { try { res = await callNano(fresh.map(([it]) => it), cfg.goals); } catch (e) { err = err || e; } }
      if (!res) {
        for (const [, , ik] of fresh) owned.get(ik)(null);
        return { ok: false, error: String(err || 'no model configured') };
      }
      for (const [it, ck, ik] of fresh) {
        const v = res.verdicts[it.id];
        if (!v) { owned.get(ik)(null); continue; }
        const cv = { ...v, model: res.model };
        out[it.id] = cv;
        cacheSet(ck, cv);
        owned.get(ik)(cv);
        if (v.verdict === 'hide') void audit().then((m) => m.addRecord({ ts: Date.now(), platform: it.platform, itemId: it.id, url: it.url || '', text: it.text, source: it.extra || '', verdict: 'hide', reason: v.reason, model: res.model })).catch(() => {});
      }
      scheduleSaveCache();
    } finally {
      for (const [, , ik] of fresh) inflight.delete(ik);
    }
  }
  return { ok: true, verdicts: out };
}

chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.type === 'classify') classify(msg.items).then(send, (e) => send({ ok: false, error: String(e) }));
  else if (msg.type === 'shown') {
    audit().then((m) => m.markShown(msg.platform, msg.itemId)).then(
      () => loadCache().then(
        () => { cacheSet(msg.platform + ':' + msg.itemId, { verdict: 'keep', reason: 'user-shown' }); scheduleSaveCache(); },
        () => {}).then(() => send({ ok: true })),
      () => send({ ok: false }));
  }
  else if (msg.type === 'openAudit') { chrome.tabs.create({ url: chrome.runtime.getURL('audit.html') }); send({ ok: true }); }
  else if (msg.type === 'auditList') { audit().then((m) => m.listRecords({ limit: 1000 })).then((r) => send({ ok: true, records: r.map(({ ts, platform, itemId, text, reason, model, shown }) => ({ ts, platform, itemId, text: text.slice(0, 50), reason, model, shown })) }), () => send({ ok: false })); }
  else if (msg.type === 'reload') { send({ ok: true }); setTimeout(() => chrome.runtime.reload(), 100); }
  else return false;
  return true;
});
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('audit.html') }));
