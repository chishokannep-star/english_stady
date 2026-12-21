// 生徒名簿（管理者が先に登録しておき、先生は生徒を選んでログイン用 QR を印刷するだけ）。
// Vercel の環境変数:
//   STAFF_KEY … 先生の合言葉（名簿を見る・QR を印刷する）
//   ADMIN_KEY … 管理者の合言葉（名簿の登録・変更・削除・QR の作り直しもできる）
//   KV_REST_API_URL / KV_REST_API_TOKEN … Upstash for Redis（acct.js と同じ）
// キー: roster（ハッシュ。生徒id → {id,name,grade,room,tok,t}）/ tok:id（合言葉の SHA-256）/ stu:id・rev:id（学習データ）
import { createHash, randomBytes } from 'node:crypto';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const STAFF = process.env.STAFF_KEY;
const ADMIN = process.env.ADMIN_KEY;
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
const newTok = () => randomBytes(24).toString('base64url');
const newId = () => 's' + Date.now().toString(36) + randomBytes(3).toString('hex');
const ID = /^[a-z0-9]{6,40}$/i;
const TOK = /^[A-Za-z0-9_-]{20,64}$/;
const GRADES = ['小学校', '中1', '中2', '中3'];
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error((j && j.error) || 'redis');
  return j.result;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.status(200).json({ ok: true, ready: Boolean(URL_ && TOKEN && STAFF) });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method' });
  if (!URL_ || !TOKEN || !STAFF) return res.status(503).json({ ok: false, reason: 'not_configured' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b) return res.status(400).json({ ok: false, reason: 'bad_request' });
  const key = String(b.key || '');
  const role = ADMIN && key === ADMIN ? 'admin' : key === STAFF ? 'staff' : null;
  if (!role) return res.status(403).json({ ok: false, reason: 'auth' });
  const admin = role === 'admin';
  try {
    if (b.op === 'ping') return res.status(200).json({ ok: true, role });

    if (b.op === 'list') {
      const h = (await redis(['HGETALL', 'roster'])) || [];
      const list = [];
      for (let i = 0; i < h.length; i += 2) { try { list.push(JSON.parse(h[i + 1])); } catch {} }
      if (list.length) {
        const revs = await redis(['MGET', ...list.map((x) => `rev:${x.id}`)]);
        list.forEach((x, i) => { x.rev = Number(revs[i] || 0); });
      }
      list.sort((a, b) => (a.grade + a.room + a.name).localeCompare(b.grade + b.room + b.name, 'ja'));
      return res.status(200).json({ ok: true, role, list });
    }

    if (!admin) return res.status(403).json({ ok: false, reason: 'admin_only' });

    if (b.op === 'add') {
      // rows: [{name, grade, room}]。この端末の生徒を名簿に入れるときは id・tok・data も来る（学習データごと移す）
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 500) : [];
      const added = [], skipped = [];
      for (const r of rows) {
        const name = clean(r.name, 30), grade = GRADES.includes(r.grade) ? r.grade : '中1', room = clean(r.room, 30);
        if (!name) continue;
        const id = ID.test(r.id || '') ? r.id : newId();
        // すでに名簿にある id は上書きしない（配ったQRが使えなくなるため）
        if (r.id && (await redis(['HGET', 'roster', id]))) { skipped.push({ id, name }); continue; }
        const tok = TOK.test(r.tok || '') ? r.tok : newTok();
        const e = { id, name, grade, room, tok, t: Date.now(), ...(r.tester ? { tester: true } : {}) };
        await redis(['HSET', 'roster', id, JSON.stringify(e)]);
        await redis(['SET', `tok:${id}`, sha(tok)]);
        if (r.data && typeof r.data === 'string' && r.data.length < 900 * 1024 && !(await redis(['EXISTS', `stu:${id}`]))) {
          await redis(['SET', `stu:${id}`, r.data]);
          await redis(['SET', `rev:${id}`, '1']);
        }
        added.push(e);
      }
      return res.status(200).json({ ok: true, added, skipped });
    }

    if (b.op === 'upd') {
      if (!ID.test(b.id || '')) return res.status(400).json({ ok: false, reason: 'bad_request' });
      const cur = await redis(['HGET', 'roster', b.id]);
      if (!cur) return res.status(404).json({ ok: false, reason: 'not_found' });
      const e = JSON.parse(cur);
      if (b.name != null) e.name = clean(b.name, 30) || e.name;
      if (GRADES.includes(b.grade)) e.grade = b.grade;
      if (b.room != null) e.room = clean(b.room, 30);
      if (b.tester != null) { if (b.tester) e.tester = true; else delete e.tester; if (e.tester) await redis(['HDEL', 'rk', b.id]); } // テスト用（ランキング・電子黒板に出さない）
      if (b.newTok) { e.tok = newTok(); await redis(['SET', `tok:${b.id}`, sha(e.tok)]); } // QR の作り直し（前の QR は使えなくなる）
      await redis(['HSET', 'roster', b.id, JSON.stringify(e)]);
      return res.status(200).json({ ok: true, e });
    }

    if (b.op === 'restore') {
      // 正式版へ切りかえる前の記録（bak:id・7日）に戻す
      if (!ID.test(b.id || '')) return res.status(400).json({ ok: false, reason: 'bad_request' });
      const bak = await redis(['GET', `bak:${b.id}`]);
      if (!bak) return res.status(404).json({ ok: false, reason: 'no_backup' });
      await redis(['SET', `stu:${b.id}`, bak]);
      const rev = await redis(['INCR', `rev:${b.id}`]);
      return res.status(200).json({ ok: true, rev });
    }

    if (b.op === 'del') {
      const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => ID.test(x)).slice(0, 500);
      for (const id of ids) {
        await redis(['HDEL', 'roster', id]);
        await redis(['HDEL', 'rk', id]);
        await redis(['DEL', `tok:${id}`, `stu:${id}`, `rev:${id}`]);
      }
      return res.status(200).json({ ok: true, n: ids.length });
    }
    return res.status(400).json({ ok: false, reason: 'op' });
  } catch {
    return res.status(502).json({ ok: false, reason: 'store' });
  }
}
