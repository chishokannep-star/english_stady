// 生徒の学習データをサーバー（Upstash Redis）に置いて、QR コードでログインした端末どうしでそろえる。
// Vercel の環境変数（Marketplace の Upstash for Redis を接続すると自動で入る）:
//   KV_REST_API_URL / KV_REST_API_TOKEN（または UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN）
// キー: stu:<id> 生徒データ(JSON) / rev:<id> 版の番号 / tok:<id> ログイン用の合言葉の SHA-256 / rk（ハッシュ）ランキング用の要約
import { createHash } from 'node:crypto';
import { cleanRank, rankRows } from './_rank.js';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const MAX = 900 * 1024; // 1件の上限（Upstash は 1MB まで）
const ID = /^[a-z0-9]{6,40}$/i;
const TOK = /^[A-Za-z0-9_-]{20,64}$/;
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
// 名簿でテスト用にした生徒（安藤テストなど）はランキングに出さない
const isTester = async (id) => { try { return Boolean(JSON.parse((await redis(['HGET', 'roster', id])) || '{}').tester); } catch { return false; } };
async function putRank(id, rk) { if (!rk) return; if (await isTester(id)) { await redis(['HDEL', 'rk', id]); return; } await redis(['HSET', 'rk', id, JSON.stringify(rk)]); }

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error((j && j.error) || 'redis');
  return j.result;
}
// 版の番号が送られてきた base と同じときだけ書き込む（ほかの端末の新しい記録を上書きしない）
const PUT = "if (redis.call('GET',KEYS[2]) or '0') ~= ARGV[1] then return -1 end redis.call('SET',KEYS[1],ARGV[2]) return redis.call('INCR',KEYS[2])";

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.status(200).json({ ok: true, ready: Boolean(URL_ && TOKEN) });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method' });
  if (!URL_ || !TOKEN) return res.status(503).json({ ok: false, reason: 'not_configured' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b || !ID.test(b.id || '') || !TOK.test(b.tok || '')) return res.status(400).json({ ok: false, reason: 'bad_request' });
  const { id, tok, op } = b;
  try {
    if (op === 'reg') {
      // 職員の端末が、ログイン用 QR を初めて作るときに合言葉を登録する（すでにあれば同じ合言葉のときだけ OK）
      const set = await redis(['SET', `tok:${id}`, sha(tok), 'NX']);
      if (set !== 'OK' && (await redis(['GET', `tok:${id}`])) !== sha(tok)) return res.status(409).json({ ok: false, reason: 'taken' });
    } else if ((await redis(['GET', `tok:${id}`])) !== sha(tok)) {
      return res.status(403).json({ ok: false, reason: 'auth' });
    }
    if (op === 'reg' || op === 'put') {
      const data = typeof b.data === 'string' ? b.data : JSON.stringify(b.data ?? null);
      if (data.length > MAX) return res.status(413).json({ ok: false, reason: 'too_large' });
      if (b.data == null) {
        await putRank(id, cleanRank(b.rk));
        const rev = Number((await redis(['GET', `rev:${id}`])) || 0);
        return res.status(200).json({ ok: true, rev });
      }
      const rev = await redis(['EVAL', PUT, '2', `stu:${id}`, `rev:${id}`, String(Number(b.base) || 0), data]);
      if (rev === -1) {
        const [cur, r] = await Promise.all([redis(['GET', `stu:${id}`]), redis(['GET', `rev:${id}`])]);
        return res.status(409).json({ ok: false, reason: 'conflict', rev: Number(r || 0), data: cur ? JSON.parse(cur) : null });
      }
      await putRank(id, cleanRank(b.rk));
      return res.status(200).json({ ok: true, rev });
    }
    if (op === 'rank') return res.status(200).json({ ok: true, ...rankRows(await redis(['HGETALL', 'rk']), id) });
    if (op === 'lcode') {
      // LINE とつなぐための6けたの番号（10分で消える）。生徒が LINE の公式アカウントに送る（api/line.js）
      let code = null;
      for (let i = 0; i < 5 && !code; i++) {
        const c = String(100000 + Math.floor(Math.random() * 900000));
        if ((await redis(['SET', `lc:${c}`, id, 'EX', '600', 'NX'])) === 'OK') code = c;
      }
      return res.status(200).json({ ok: Boolean(code), code, bot: process.env.LINE_BOT_ID || '', linked: Boolean(await redis(['GET', `lu:${id}`])) });
    }
    if (op === 'lstate') return res.status(200).json({ ok: true, ready: Boolean(process.env.LINE_CHANNEL_ACCESS_TOKEN), bot: process.env.LINE_BOT_ID || '', linked: Boolean(await redis(['GET', `lu:${id}`])) });
    if (op === 'prof') { let prof = null; try { const e = JSON.parse((await redis(['HGET', 'roster', id])) || 'null'); if (e) prof = { name: e.name, grade: e.grade, room: e.room, tester: Boolean(e.tester) }; } catch {} return res.status(200).json({ ok: true, prof }); }
    if (op === 'rev') return res.status(200).json({ ok: true, rev: Number((await redis(['GET', `rev:${id}`])) || 0) });
    if (op === 'get') {
      const [cur, r, ro] = await Promise.all([redis(['GET', `stu:${id}`]), redis(['GET', `rev:${id}`]), redis(['HGET', 'roster', id])]);
      // まだ学習データがない名簿の生徒は、名簿の名前・学年・教室を返す（端末で新しくつくる）
      let prof = null;
      if (ro) { try { const e = JSON.parse(ro); prof = { name: e.name, grade: e.grade, room: e.room, tester: Boolean(e.tester) }; } catch {} }
      return res.status(200).json({ ok: true, rev: Number(r || 0), data: cur ? JSON.parse(cur) : null, prof });
    }
    return res.status(400).json({ ok: false, reason: 'op' });
  } catch {
    return res.status(502).json({ ok: false, reason: 'store' });
  }
}
