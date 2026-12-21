// QRでログインしたとき、試用版のころの記録を学習ログ（スプレッドシート）から読み出す。
// 端末を変えた・ブラウザの記録が消えた生徒のため。Apps Script の op 'restore'（apps_script/Code.gs）を呼ぶ。
// 生徒のログイン用の合言葉（tok）で本人か確かめてから、その生徒の行だけを返す。
import { createHash } from 'node:crypto';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ID = /^[a-z0-9]{6,40}$/i;
const TOK = /^[A-Za-z0-9_-]{20,64}$/;
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error((j && j.error) || 'redis');
  return j.result;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const url = process.env.LOG_SCRIPT_URL, token = process.env.LOG_SCRIPT_TOKEN;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method' });
  if (!URL_ || !TOKEN || !url || !token) return res.status(503).json({ ok: false, reason: 'not_configured' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b || !ID.test(b.id || '') || !TOK.test(b.tok || '')) return res.status(400).json({ ok: false, reason: 'bad_request' });
  try {
    if ((await redis(['GET', `tok:${b.id}`])) !== sha(b.tok)) return res.status(403).json({ ok: false, reason: 'auth' });
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token, op: 'restore', sid: b.id }), redirect: 'follow' });
    const j = await r.json().catch(() => null);
    // 古い Apps Script（restore がない）は書き込みの返事を返すので、answers がなければ「使えない」とする
    if (!j || !j.ok || !Array.isArray(j.answers)) return res.status(200).json({ ok: false, reason: 'script_old' });
    return res.status(200).json({ ok: true, answers: j.answers.slice(0, 20000), sessions: (j.sessions || []).slice(0, 2000), student: j.student || null });
  } catch {
    return res.status(502).json({ ok: false, reason: 'script_unreachable' });
  }
}
