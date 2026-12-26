// 特訓会（12/24〜）の設定とリアルタイム進捗
// キー: tk:cfg（JSON 設定）/ tk:<id>:live（ハッシュ。生徒id → 進捗の要約）/ tk:<id>:feed（リスト。合格などの通知 新しい順）/ bak:<生徒id>（正式版へ切りかえる前の記録・7日）
// op:
//   cfg   … だれでも。設定 {id,title,date,ended,official}
//   up    … 生徒（id + 合言葉）。進捗の要約 sum と通知 feed を送る。特訓会の日で、終わっていないときだけ記録
//   bak   … 生徒。正式版へ切りかえる前の記録をとっておく（7日）
//   staff … 職員（STAFF_KEY / ADMIN_KEY）。本名つきの一覧
//   board … 職員。電子黒板用（ニックネームだけ）
//   set   … 職員。日付・終了・再開
//   study … 職員。学習記録（生徒ごとの7日間のまとめと、最近の学習）
//   mtab  … 職員。修得表（生徒ごとの修得した単語・合格したステージ）
import { createHash } from 'node:crypto';
import { rankRows } from './_rank.js';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const STAFF = process.env.STAFF_KEY;
const ADMIN = process.env.ADMIN_KEY;
const ID = /^[a-z0-9]{6,40}$/i;
const TOK = /^[A-Za-z0-9_-]{20,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
const n0 = (v, max = 1e6) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
export const DEFAULT = { id: 'tk20261224', title: '12/24 特訓会', date: '2026-12-24', started: false, ended: false, official: '2026-12-24' };
// ガチャ券のプレゼント（職員画面から配る）。gifts リストに新しい順。生徒の端末が cfg と一緒に受け取り、まだ受け取っていないものを券にする
async function giftsOf() { return ((await redis(['LRANGE', 'gifts', '0', '49'])) || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter((g) => g && Date.now() - g.t < 14 * 864e5); }

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new Error((j && j.error) || 'redis');
  return j.result;
}
// 日本時間の今日
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
// 特訓会の記録は開催日ごとに分ける（リハーサルの記録が当日に残らないように）
const kLive = (cfg) => `tk:${cfg.id}:${cfg.date}:live`, kFeed = (cfg) => `tk:${cfg.id}:${cfg.date}:feed`;
// tk:cfg を3秒だけ覚えておく（同じ関数のインスタンスで続けて呼ばれたときの Redis の呼び出しを減らす）
let CFG = null, CFGT = 0;
async function cfgOf() {
  if (CFG && Date.now() - CFGT < 3000) return CFG;
  CFG = await cfgRead(); CFGT = Date.now(); return CFG;
}
async function cfgRead() {
  const c = await redis(['GET', 'tk:cfg']);
  try { return { ...DEFAULT, ...(c ? JSON.parse(c) : {}) }; } catch { return { ...DEFAULT }; }
}
const rowsOf = (all) => {
  const out = [];
  for (let i = 0; i + 1 < (all || []).length; i += 2) { try { out.push({ id: all[i], ...JSON.parse(all[i + 1]) }); } catch {} }
  return out;
};
function cleanSum(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    nick: str(s.nick, 10) || 'ななし', title: str(s.title, 16), grade: ['中1', '中2', '中3'].includes(s.grade) ? s.grade : '',
    wm: n0(s.wm), gm: n0(s.gm), gn: n0(s.gn, 5000), pass: n0(s.pass, 999), ans: n0(s.ans), ok: n0(s.ok),
    stage: str(s.stage, 40), look: /^(egg|s\d_[a-z_]+)$/.test(s.look || '') ? s.look : 'egg', fx: str(s.fx, 20),
    gacha: n0(s.gacha, 999), la: n0(s.la, 9e15), t: Date.now(),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ ok: false, reason: 'not_configured' });
  let b = req.method === 'GET' ? { op: 'cfg', id: String(req.query?.id || '') } : req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b) return res.status(400).json({ ok: false, reason: 'bad_request' });
  try {
    const cfg = await cfgOf();
    if (b.op === 'cfg') {
      // 生徒には、自分に関係のあるプレゼントだけ（ids は自分の id が入っているかだけ）
      const me = String(b.id || ''), gifts = (await giftsOf()).filter((g) => g.to !== 'ids' || (me && g.ids.includes(me))).map(({ id, n, to, msg, t }) => ({ id, n, to, msg, t }));
      return res.status(200).json({ ok: true, cfg, today: today(), gifts });
    }

    if (b.op === 'up' || b.op === 'bak') {
      if (!ID.test(b.id || '') || !TOK.test(b.tok || '')) return res.status(400).json({ ok: false, reason: 'bad_request' });
      if ((await redis(['GET', `tok:${b.id}`])) !== sha(b.tok)) return res.status(403).json({ ok: false, reason: 'auth' });
      if (b.op === 'bak') {
        const cur = await redis(['GET', `stu:${b.id}`]);
        if (cur && !(await redis(['GET', `bak:${b.id}`]))) await redis(['SET', `bak:${b.id}`, cur, 'EX', '604800']);
        return res.status(200).json({ ok: true, saved: Boolean(cur) });
      }
      if (cfg.ended || !cfg.started || cfg.date !== today()) return res.status(200).json({ ok: true, live: false, cfg });
      const sum = cleanSum(b.sum);
      // テスト用の生徒かどうかは、職員画面・電子黒板に出すときに名簿と突き合わせる（ここでは名簿を読まない）
      if (sum) await redis(['HSET', kLive(cfg), b.id, JSON.stringify(sum)]);
      const feed = (Array.isArray(b.feed) ? b.feed : []).filter((f) => f && typeof f === 'object').slice(0, 3);
      if (feed.length) {
        const items = feed.map((f) => JSON.stringify({ id: b.id, type: ['pass', 'all', 'sr'].includes(f.type) ? f.type : 'pass', label: str(f.label, 40), nick: sum?.nick || 'ななし', grade: sum?.grade || '', look: sum?.look || 'egg', t: Date.now() }));
        await redis(['LPUSH', kFeed(cfg), ...items]);
        await redis(['LTRIM', kFeed(cfg), '0', '59']);
      }
      return res.status(200).json({ ok: true, live: true, cfg });
    }

    const key = String(b.key || '');
    const staff = (ADMIN && key === ADMIN) || (STAFF && key === STAFF);
    // 電子黒板だけは、見るだけの合言葉 BOARD_KEY（あれば）でも開ける
    const board = staff || (process.env.BOARD_KEY && key === process.env.BOARD_KEY && b.op === 'board');
    if (!board) return res.status(403).json({ ok: false, reason: 'auth' });

    if (b.op === 'set') {
      const next = { ...cfg };
      if (b.date !== undefined) { if (!DATE.test(b.date)) return res.status(400).json({ ok: false, reason: 'date' }); next.date = b.date; }
      if (b.ended !== undefined) { next.ended = Boolean(b.ended); next.endedAt = next.ended ? Date.now() : null; }
      if (b.started !== undefined) { next.started = Boolean(b.started); next.startedAt = next.started ? Date.now() : null; }
      await redis(['SET', 'tk:cfg', JSON.stringify(next)]); CFG = next; CFGT = Date.now();
      return res.status(200).json({ ok: true, cfg: next });
    }
    if (b.op === 'gift') {
      // ガチャ券を配る：to = 'all'（名簿の全員）・'中1'〜'中3'・'ids'（えらんだ生徒）
      const n = Math.min(10, Math.max(1, Math.floor(Number(b.n) || 1)));
      const to = ['all', '中1', '中2', '中3', 'ids'].includes(b.to) ? b.to : 'all';
      const ids = to === 'ids' ? (Array.isArray(b.ids) ? b.ids : []).filter((x) => ID.test(x)).slice(0, 300) : [];
      if (to === 'ids' && !ids.length) return res.status(400).json({ ok: false, reason: 'ids' });
      const g = { id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), n, to, ids, msg: str(b.msg, 60), t: Date.now() };
      await redis(['LPUSH', 'gifts', JSON.stringify(g)]); await redis(['LTRIM', 'gifts', '0', '99']);
      return res.status(200).json({ ok: true, gift: g });
    }
    if (b.op === 'gifts') return res.status(200).json({ ok: true, gifts: await giftsOf() });
    if (b.op === 'study') {
      // 学習記録（職員画面）：名簿の生徒ごとの最後の学習・7日間の問題数・正答率・新しく修得など、と全員の最近の学習（新しい順）。
      // 生徒の記録（stu:<id> の sess＝1回ごとの学習、log＝1問ごとの回答）から計算する。テスト用の生徒は出さない
      const roster = rowsOf(await redis(['HGETALL', 'roster'])).filter((r) => !r.tester);
      const now = Date.now(), dk = (t) => Math.floor((t + 9 * 3600e3) / 864e5), today = dk(now), from = today - 6;
      const rows = [], recent = [];
      for (let i = 0; i < roster.length; i += 8) {
        const ch = roster.slice(i, i + 8);
        const ds = (await redis(['MGET', ...ch.map((r) => `stu:${r.id}`)])) || [];
        ch.forEach((r, j) => {
          let d = null; try { d = ds[j] ? JSON.parse(ds[j]) : null; } catch {}
          const log = Array.isArray(d?.log) ? d.log : [], sess = Array.isArray(d?.sess) ? d.sess : [];
          const dir = d?.dir === 'je' ? 'je' : 'ej', P = d?.prog?.[dir] || {};
          // 問題数・正答率・学習した日は、1回ごとの学習（途中でやめた回＝kind 'stop' は数えない）から出す
          const days = [0, 0, 0, 0, 0, 0, 0]; let a7 = 0, ok7 = 0, la = 0;
          for (const x of log) { const t = Number(x?.t) || 0; if (t > la) la = t; }
          let nm7 = 0, pass7 = 0, s7 = 0;
          for (const x of sess) {
            const t = Number(x?.t) || 0; if (t > la) la = t;
            const k = dk(t);
            if (k >= from && k <= today && x.kind !== 'stop') { const n = Number(x.n) || 0; days[k - from] += n; a7 += n; ok7 += Number(x.ok) || 0; }
            if (k >= from) {
              s7++; nm7 += Number(x.nm) || 0; if (x.pass === true) pass7++;
              recent.push({ t, id: r.id, name: r.name, grade: r.grade, room: r.room || '', label: String(x.label || '').slice(0, 60), kind: String(x.kind || ''), n: Number(x.n) || 0, ok: Number(x.ok) || 0, nm: Number(x.nm) || 0, pass: x.pass === true ? 1 : x.pass === false ? 0 : null });
            }
          }
          rows.push({ id: r.id, name: r.name, grade: r.grade, room: r.room || '', login: Boolean(d), la, days, a7, ok7, today: days[6], s7, nm7, pass7, tm: Object.keys(P).filter((k) => P[k] && P[k].m).length });
        });
      }
      recent.sort((a, b) => b.t - a.t);
      return res.status(200).json({ ok: true, rows, recent: recent.slice(0, 80), now, from });
    }
    if (b.op === 'mtab') {
      // 修得表（職員画面・掲示用）：名簿の生徒ごとに、いまの向き（英→日／日→英）で修得した単語のキーと合格したステージのキー。
      // 単語とunitの対応は職員画面が words.json から計算する。テスト用の生徒は出さない
      const roster = rowsOf(await redis(['HGETALL', 'roster'])).filter((r) => !r.tester && ['中1', '中2', '中3'].includes(r.grade));
      const rows = [];
      for (let i = 0; i < roster.length; i += 8) {
        const ch = roster.slice(i, i + 8);
        const ds = (await redis(['MGET', ...ch.map((r) => `stu:${r.id}`)])) || [];
        ch.forEach((r, j) => {
          let d = null; try { d = ds[j] ? JSON.parse(ds[j]) : null; } catch {}
          const dir = d?.dir === 'je' ? 'je' : 'ej', P = d?.prog?.[dir] || {}, St = d?.stages?.[dir] || {};
          rows.push({ id: r.id, name: r.name, grade: r.grade, room: r.room || '', dir, login: Boolean(d),
            m: Object.keys(P).filter((k) => P[k] && P[k].m),
            cl: Object.keys(St).filter((k) => /^(R:sec\||F:|U:)/.test(k) && !k.endsWith(':star')) });
        });
      }
      return res.status(200).json({ ok: true, rows, now: Date.now() });
    }
    if (b.op === 'rank') {
      // 職員画面（staff.html）のランキング：本名・教室つき。テスト用の生徒は出さない
      const all = await redis(['HGETALL', 'rk']);
      const roster = rowsOf(await redis(['HGETALL', 'roster'])).reduce((m, r) => (m[r.id] = r, m), {});
      const ids = [], ok = []; for (let i = 0; i + 1 < (all || []).length; i += 2) { try { JSON.parse(all[i + 1]); ids.push(all[i]); ok.push(all[i], all[i + 1]); } catch {} }
      const { wk, rows } = rankRows(ok, null);
      const out = rows.map((r, i) => ({ ...r, me: undefined, name: roster[ids[i]]?.name || '', room: roster[ids[i]]?.room || '', tester: Boolean(roster[ids[i]]?.tester) })).filter((r) => !r.tester);
      return res.status(200).json({ ok: true, wk, rows: out, now: Date.now() });
    }
    const live = rowsOf(await redis(['HGETALL', kLive(cfg)]));
    const roster = rowsOf(await redis(['HGETALL', 'roster'])).reduce((m, r) => (m[r.id] = r, m), {});
    const isT = (id) => Boolean(roster[id]?.tester);
    const feedOf = async () => ((await redis(['LRANGE', kFeed(cfg), '0', '29'])) || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter((f) => f && !isT(f.id)).map(({ id, ...f }) => f);
    if (b.op === 'staff') {
      const rows = live.map((r) => ({ ...r, name: roster[r.id]?.name || '', room: roster[r.id]?.room || '', tester: isT(r.id) || undefined }));
      const feed = b.feed ? await feedOf() : undefined;
      return res.status(200).json({ ok: true, cfg, today: today(), now: Date.now(), rows, feed });
    }
    if (b.op === 'board') {
      const feed = await feedOf();
      const rows = live.filter((r) => !isT(r.id)).map(({ nick, title, grade, wm, gm, gn, look, fx, pass }) => ({ nick, title, grade, wm, gm, gn, look, fx, pass }));
      return res.status(200).json({ ok: true, cfg, today: today(), now: Date.now(), rows, feed });
    }
    return res.status(400).json({ ok: false, reason: 'op' });
  } catch (e) {
    return res.status(500).json({ ok: false, reason: 'server' });
  }
}
