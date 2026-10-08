// Usage: node bench/run.mjs <model> [<model>...]   (reads MESH_API_KEY from .env; supports chat and Jev)
import fs from 'node:fs';
import { buildMessages, parseVerdicts, isJev, buildJevRequest, parseJevAnswer } from '../extension/src/prompt.js';
const env = Object.fromEntries(fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
let pricing = {};
try { pricing = Object.fromEntries(JSON.parse(fs.readFileSync('/tmp/mesh_models.json', 'utf8')).map((m) => [m.id, m.pricing])); } catch {}
// labeled.json is a private, gitignored set of real items; fall back to the synthetic sample.
const fixtureFile = fs.existsSync(new URL('../fixtures/labeled.json', import.meta.url)) ? 'labeled.json' : 'sample.json';
const data = JSON.parse(fs.readFileSync(new URL('../fixtures/' + fixtureFile, import.meta.url), 'utf8'));
const BATCH = 10;
const CHAT_CONCURRENCY = 4;
const DEEPSEEK_RE = /deepseek/;
const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
for (const model of process.argv.slice(2)) {
  const lat = []; let tin = 0, tout = 0, hits = {}, fail = 0;
  if (isJev(model)) {
    let next = 0;
    const worker = async () => {
      while (next < data.length) {
        const item = data[next++];
        const t0 = Date.now();
        try {
          const r = await fetch('https://api.meshapi.ai/v1/evaluate', { method: 'POST', headers: { Authorization: 'Bearer ' + env.MESH_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(buildJevRequest(item, model)) });
          const j = await r.json();
          tin += j.usage?.input_tokens || 0;
          if (!r.ok) { fail++; continue; }
          const v = parseJevAnswer(j); if (!v) { fail++; continue; }
          hits[item.id] = v;
        } catch (e) { fail++; console.error(model, e.message); }
        finally { lat.push(Date.now() - t0); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, data.length) }, worker));
  } else {
    // Bounded concurrency over batches (Jev path already uses 8 workers).
    // Metrics semantics unchanged: lat holds one per-batch latency, tin/tout
    // are totals, hits/fail aggregate the same way; only wall time shrinks.
    const starts = [];
    for (let i = 0; i < data.length; i += BATCH) starts.push(i);
    let next = 0;
    const worker = async () => {
      while (next < starts.length) {
        const s = starts[next++];
        const batch = data.slice(s, s + BATCH);
        const t0 = Date.now();
        try {
          const r = await fetch('https://api.meshapi.ai/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + env.MESH_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: buildMessages(batch), temperature: 0, max_tokens: 1500, ...(DEEPSEEK_RE.test(model) ? { reasoning_effort: 'none' } : {}) }) });
          const j = await r.json(); lat.push(Date.now() - t0);
          tin += j.usage?.prompt_tokens || 0; tout += j.usage?.completion_tokens || 0;
          const v = parseVerdicts(j.choices?.[0]?.message?.content); if (!v) { fail++; console.error(model, 'parse fail', JSON.stringify(j).slice(0, 200)); continue; }
          Object.assign(hits, v);
        } catch (e) { fail++; console.error(model, e.message); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHAT_CONCURRENCY, starts.length) }, worker));
  }
  let tp = 0, fpStrict = 0, fpKeep = 0, fn = 0, missing = 0;
  for (const d of data) {
    const p = hits[d.id]; if (!p) { missing++; continue; }
    const ph = p.verdict === 'hide';
    if (ph && d.label === 'hide') tp++; else if (ph) { fpStrict++; if (d.label === 'keep') fpKeep++; } else if (d.label === 'hide') fn++;
  }
  const pr = pricing[model]; const cost = isJev(model) ? tin * 0.042 / 1e6 : pr ? (tin * +pr.prompt_usd_per_1m + tout * +pr.completion_usd_per_1m) / 1e6 : null;
  const sortedLat = lat.slice().sort((x, y) => x - y);
  console.log(JSON.stringify({ model, prec: +(tp / Math.max(1, tp + fpStrict)).toFixed(2), recall: +(tp / Math.max(1, tp + fn)).toFixed(2), tp, fpStrict, fpKeepLabel: fpKeep, fn, missing, fail, p50ms: pct(sortedLat, .5), p95ms: pct(sortedLat, .95), costPer1kItems: cost === null ? null : +(cost / data.length * 1000).toFixed(4), tout }));
}
