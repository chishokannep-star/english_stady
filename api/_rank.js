// ランキング（QR ログインしている生徒だけ）
// 生徒の端末が記録を送る（acct put）ときに、成績の要約 rk を一緒に送る → Redis のハッシュ rk に <生徒id> = JSON で置く
// 名前はニックネームだけ。本名・id は外に出さない
const GRADES = ['中1', '中2', '中3'];
const LOOK = /^(egg|s\d_[a-z_]+?)(_(lo|hi))?$/;
const n0 = (v, max = 1e6) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

// 日本時間の今週の月曜日（YYYY-MM-DD）
export function weekKey(t = Date.now()) {
  const d = new Date(t + 9 * 3600e3);
  const wd = (d.getUTCDay() + 6) % 7;
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - wd));
  return m.toISOString().slice(0, 10);
}

// 端末から来た rk を、保存してよい形にそろえる
export function cleanRank(rk) {
  if (!rk || typeof rk !== 'object') return null;
  const nick = String(rk.nick || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 10);
  return {
    nick: nick || 'ななし',
    title: String(rk.title || '').replace(/[\u0000-\u001f<>]/g, '').slice(0, 16),
    grade: GRADES.includes(rk.grade) ? rk.grade : '',
    tm: n0(rk.tm), // 累計の修得数
    wk: /^\d{4}-\d{2}-\d{2}$/.test(rk.wk || '') ? rk.wk : '', // 週（月曜日）
    wn: n0(rk.wn), // その週の修得数
    ml: n0(rk.ml, 9999), // モンスターLv（いちばん高いモンスター）
    look: LOOK.test(rk.look || '') ? rk.look : 'egg',
    ic: /^[im]\d{1,2}$/.test(rk.ic || '') ? rk.ic : '', // ランキングのアイコン（ガチャの景品）
    mname: String(rk.mname || '').slice(0, 20),
    gl: n0(rk.gl, 99), // がんばりLv
    t: Date.now(),
  };
}

// 一覧。meId の行に me:true をつける。がんばりLv は14日間学習がないと0
export function rankRows(all, meId) {
  const wk = weekKey(), old = Date.now() - 14 * 864e5, rows = [];
  for (let i = 0; i + 1 < (all || []).length; i += 2) {
    let r;
    try { r = JSON.parse(all[i + 1]); } catch { continue; }
    rows.push({ nick: r.nick, title: r.title || '', grade: r.grade, tm: r.tm, wn: r.wk === wk ? r.wn : 0, ml: r.ml, look: r.look, ic: r.ic || '', mname: r.mname, gl: r.t > old ? r.gl : 0, me: all[i] === meId || undefined });
  }
  return { wk, rows };
}

// 順位（同じ値は同じ順位）
export function ranked(rows, key) {
  const a = rows.filter((r) => r[key] > 0).sort((x, y) => y[key] - x[key]);
  let last = null, rank = 0;
  return a.map((r, i) => { if (r[key] !== last) { rank = i + 1; last = r[key]; } return { ...r, rank }; });
}
