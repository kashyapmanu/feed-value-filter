// Shared by the extension service worker and bench/run.mjs so the benchmark measures the real prompt.
export const DEFAULT_GOALS = 'career growth and skills, AI/engineering, personal finance and investing, health and fitness';

const HIDE_DEF = 'clearly time-pass: clickbait or shock titles, rage/engagement bait, politics shouting matches, celebrity gossip or drama, memes, viral cringe, karma-farming or "what is this?" posts, anime/manhwa recaps, stunt/challenge videos, random-trivia shorts, ads and self-promo.';
const KEEP_DEF = (goals) => `real value for the goals above (${goals}): technical or educational content, career/hiring advice, finance or economics with substance, evidence-based health/fitness, substantive explainers or news, genuinely useful how-to.`;
const BORDER_DEF = 'anything in between or uncertain. Be conservative: when unsure, answer "borderline". Wrongly hiding something valuable is much worse than showing junk.';
const cleanGoals = (g) => String(g || '').replace(/\s+/g, ' ').trim().slice(0, 600) || DEFAULT_GOALS;

export function buildRubric(goals) {
  const g = cleanGoals(goals);
  return `You triage feed items for one reader. Their goals: ${g}.
For each item decide:
- "hide": ${HIDE_DEF}
- "keep": ${KEEP_DEF(g)}
- "borderline": ${BORDER_DEF}
Reply with ONLY a JSON array, one object per item, same order: [{"id":"<id>","verdict":"hide|keep|borderline","reason":"<=8 words"}]`;
}
export const RUBRIC = buildRubric(DEFAULT_GOALS);

export function buildMessages(items, goals) {
  const lines = items.map((it) => `${it.id} | ${it.platform} | ${it.extra ? it.extra + ' | ' : ''}${String(it.text).slice(0, 300).replace(/\s+/g, ' ')}`);
  return [
    { role: 'system', content: buildRubric(goals) },
    { role: 'user', content: 'Items (id | platform | source | text):\n' + lines.join('\n') },
  ];
}

export function parseVerdicts(text) {
  const m = String(text).match(/\[[\s\S]*\]/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[0]);
    const out = {};
    for (const v of arr) if (v && v.id && ['hide', 'keep', 'borderline'].includes(v.verdict)) out[v.id] = { verdict: v.verdict, reason: String(v.reason || '').slice(0, 80) };
    return out;
  } catch { return null; }
}

export const JEV_MODEL = 'typesafe/jev-1.13';
export const isJev = (m) => /(^|\/)jev(-|$)/.test(m || '');
export const HIDE_P = 0.7;

// Verdict question objects are frozen and memoized per goals string, so the static
// instructions/criteria cost zero per-item allocation.
const _jevVerdicts = new Map();
function jevVerdict(goals) {
  const g = cleanGoals(goals);
  let v = _jevVerdicts.get(g);
  if (!v) {
    const criteria = Object.freeze({ hide: HIDE_DEF[0].toUpperCase() + HIDE_DEF.slice(1), keep: KEEP_DEF(g)[0].toUpperCase() + KEEP_DEF(g).slice(1), borderline: BORDER_DEF[0].toUpperCase() + BORDER_DEF.slice(1) });
    v = Object.freeze({ type: 'choice', instructions: `Triage this feed item for a reader whose goals are: ${g}.`, criteria });
    _jevVerdicts.set(g, v);
  }
  return v;
}

export function buildJevRequest(item, model, goals) {
  const text = String(item.text).slice(0, 300).replace(/\s+/g, ' ');
  return {
    model,
    state: `${item.platform} | ${item.extra ? item.extra + ' | ' : ''}${text}`,
    questions: { verdict: jevVerdict(goals) },
  };
}

export function parseJevAnswer(json) {
  const v = json?.answers?.verdict;
  if (!v || v.type !== 'choice' || !['hide', 'keep', 'borderline'].includes(v.choice)) return null;
  const hideP = typeof v.probabilities?.hide === 'number' ? v.probabilities.hide : null;
  const verdict = hideP >= HIDE_P ? 'hide' : v.choice === 'keep' ? 'keep' : 'borderline';
  const reason = hideP === null ? `jev choice=${v.choice}` : `jev p(hide)=${hideP}`;
  return { verdict, reason: reason.slice(0, 80) };
}
