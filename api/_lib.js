// LINE 連携の共通部品（"_" で始まるファイルは Vercel の関数にならない）
import { createHmac, timingSafeEqual } from 'node:crypto';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const APP_URL = process.env.APP_URL || 'https://english-stady.vercel.app';
export const LINE_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
export const LINE_SECRET = process.env.LINE_CHANNEL_SECRET;
const AI_KEY = process.env.ANTHROPIC_API_KEY;
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';

export async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error((j && j.error) || 'redis');
  return j.result;
}
export const storeReady = () => Boolean(URL_ && TOKEN);

export function lineSigOk(raw, sig) {
  if (!LINE_SECRET || !sig) return false;
  const a = Buffer.from(createHmac('sha256', LINE_SECRET).update(raw).digest('base64'));
  const b = Buffer.from(String(sig));
  return a.length === b.length && timingSafeEqual(a, b);
}
export async function lineApi(path, body, method = 'POST') {
  const r = await fetch(`https://api.line.me${path}`, {
    method, headers: { Authorization: `Bearer ${LINE_TOKEN}`, 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`line ${path} ${r.status} ${await r.text().catch(() => '')}`);
  return r.headers.get('content-type')?.includes('json') ? r.json() : null;
}
export const reply = (token, texts) => lineApi('/v2/bot/message/reply', { replyToken: token, messages: [].concat(texts).map((t) => (typeof t === 'string' ? { type: 'text', text: t } : t)) });
export const push = (to, texts) => lineApi('/v2/bot/message/push', { to, messages: [].concat(texts).map((t) => (typeof t === 'string' ? { type: 'text', text: t } : t)) });

// ---------- 学習データのまとめ（AI に渡すのはこの数字と単語だけ。名前は渡さない） ----------
let WORDS = null;
async function words() {
  if (WORDS) return WORDS;
  const r = await fetch(`${APP_URL}/words.json`);
  const a = await r.json();
  WORDS = new Map(a.map((x) => [x.i, x]));
  return WORDS;
}
const DAY = 864e5;
const nk = (v) => String(v).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const dk = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10); // 日本時間の日付

export async function summarize(s) {
  const W = await words();
  const now = Date.now(), log = s.log || [];
  const w7 = log.filter((x) => x.t > now - 7 * DAY), w14 = log.filter((x) => x.t > now - 14 * DAY);
  const days7 = new Set(w7.map((x) => dk(x.t))).size;
  const last = log.length ? log[log.length - 1].t : 0;
  const ok7 = w7.filter((x) => x.ok).length;
  // まちがいの多い単語（最近2週間）
  const miss = new Map();
  for (const x of w14) if (!x.ok) miss.set(x.i, (miss.get(x.i) || 0) + 1);
  const weak = [...miss.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([i, n]) => { const w = W.get(i); return w ? `${w.en}（${w.ja}）×${n}` : null; }).filter(Boolean);
  // 修得数
  const P = s.prog || {};
  const mastered = new Set([...Object.entries(P.ej || {}), ...Object.entries(P.je || {})].filter(([, p]) => p && p.m).map(([k]) => k)).size;
  let course = null;
  if (['中1', '中2', '中3'].includes(s.grade)) {
    const keys = new Set([...W.values()].filter((x) => x.g === s.grade).map((x) => `${nk(x.en)}|${nk(x.ja)}`));
    let done = 0;
    for (const k of keys) if (P.ej?.[k]?.e || P.je?.[k]?.e) done++;
    course = { grade: s.grade, done, total: keys.size };
  }
  const g = s.gan || {};
  return {
    grade: s.grade, goal: s.goal || '', dir: s.dir === 'je' ? '日本語→英語' : '英語→日本語',
    answers7: w7.length, correct7: w7.length ? Math.round((ok7 / w7.length) * 100) : null, days7,
    lastStudyDaysAgo: last ? Math.floor((now - last) / DAY) : null,
    mastered, course, weak, hasRange: Boolean(s.range && s.range.parts && s.range.parts.length),
    streak: g.st || 0, points: s.sp || 0,
  };
}

// ---------- 次の学習の提案（AI。鍵がないときは決まった文） ----------
function ruleText(m) {
  if (m.lastStudyDaysAgo == null) return 'まだ学習の記録がありません。まずは全範囲修得モードで、最初のステージを1回（15問）やってみよう！';
  const a = [];
  if (m.lastStudyDaysAgo >= 3) a.push(`最後の学習から${m.lastStudyDaysAgo}日たっています。今日は15問だけでもOK、1回やってみよう。`);
  else a.push(`この1週間で${m.days7}日・${m.answers7}問がんばりました${m.correct7 != null ? `（正解率${m.correct7}%）` : ''}。`);
  if (m.weak.length) a.push(`まちがいが多い単語：${m.weak.slice(0, 3).map((x) => x.replace(/×\d+$/, '')).join('、')}。ここを先に復習しよう。`);
  if (m.course) a.push(`${m.course.grade}コースは ${m.course.done}/${m.course.total} 語。次のステージに進もう。`);
  return a.join('\n');
}

export async function suggest(s, kind = 'next') {
  const m = await summarize(s);
  if (!AI_KEY) return ruleText(m);
  const sys = 'あなたは中学生の英単語学習を応援する塾の先生です。生徒本人にLINEで送る短いメッセージを書きます。'
    + 'きまり：日本語で、やさしく前向きに。全体で200字以内、2〜4文。数字は渡されたデータだけを使い、作らない。'
    + '次にアプリでやること（全範囲修得モード／テスト範囲モード／苦手な単語の復習など）を具体的に1〜2つ示す。'
    + '責めない。絵文字は1つまで。あいさつや名前は書かない（こちらで付ける）。';
  const user = `${kind === 'week' ? '今週の学習のふりかえりと、来週の目標' : '次の学習の提案'}を書いてください。\n学習データ：${JSON.stringify(m)}`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 400, system: sys, messages: [{ role: 'user', content: user }] }),
    });
    const j = await r.json();
    const t = (j.content || []).map((c) => c.text || '').join('').trim();
    return t || ruleText(m);
  } catch {
    return ruleText(m);
  }
}

export async function studentOf(id) {
  const [d, ro] = await Promise.all([redis(['GET', `stu:${id}`]), redis(['HGET', 'roster', id])]);
  let s = null, prof = null;
  try { s = d ? JSON.parse(d) : null; } catch {}
  try { prof = ro ? JSON.parse(ro) : null; } catch {}
  if (!s && prof) s = { name: prof.name, grade: prof.grade, log: [], prog: {} };
  if (s && prof) s.name = prof.name;
  return s;
}
