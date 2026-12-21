/**
 * 英単語トレーニング → スプレッドシート「英単語トレーニング 学習ログ」への書き込み口
 *
 * 置き方（スプレッドシートを開いて）
 *   1. 拡張機能 → Apps Script を開き、このファイルの中身をすべて貼り付けて保存
 *   2. プロジェクトの設定（歯車）→ スクリプト プロパティ に TOKEN を追加（長めの合言葉。Vercel の LOG_SCRIPT_TOKEN と同じ値）
 *   3. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」、実行するユーザー「自分」、アクセスできるユーザー「全員」
 *   4. 表示された URL（…/exec）を Vercel の LOG_SCRIPT_URL に入れる
 *
 * 届くもの（Vercel の api/log.js が中継する）
 *   { token, batch, answers: [...], sessions: [...], students: [...] }
 * 見出しの行と列の順番はアプリとそろえてあるので、変えないこと。
 */
const TAB_STUDENTS = '生徒';
const TAB_SESSIONS = '学習記録';
const TAB_ANSWERS = '回答ログ';

function doGet() {
  return json_({ ok: true, app: 'eitan-log' });
}

function doPost(e) {
  let body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, reason: 'bad_json' }); }
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || body.token !== token) return json_({ ok: false, reason: 'invalid_token' });

  // QRで別の端末からログインしたとき、この生徒の記録を読み出して返す（api/restore.js から。書き込みはしない）
  if (body.op === 'restore') return json_(restore_(String(body.sid || '')));

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return json_({ ok: false, reason: 'busy' });
  try {
    // 同じまとまりを2回受け取ったとき（送信のやり直し）は書かない
    const cache = CacheService.getScriptCache();
    const batch = String(body.batch || '').slice(0, 64);
    if (batch && cache.get('b:' + batch)) return json_({ ok: true, duplicate: true });

    const ss = SpreadsheetApp.getActive();
    const now = new Date();
    const answers = (body.answers || []).slice(0, 1000);
    const sessions = (body.sessions || []).slice(0, 200);
    const students = (body.students || []).slice(0, 50);

    if (answers.length) {
      appendRows_(ss.getSheetByName(TAB_ANSWERS), 1, answers.map(function (r) {
        return [now, date_(r.t), t_(r.sid), t_(r.name), t_(r.grade), t_(r.room), t_(r.mode), t_(r.kind), t_(r.range), t_(r.dir),
          t_(r.wid), t_(r.en), t_(r.ja), r.ok ? '○' : '×', num_(r.sec)];
      }));
    }
    if (sessions.length) {
      const sh = ss.getSheetByName(TAB_SESSIONS);
      const start = nextRow_(sh);
      // M列（正答率）は見出しの式で計算するので書かない
      appendRows_(sh, 1, sessions.map(function (r) {
        return [now, date_(r.t), t_(r.sid), t_(r.name), t_(r.grade), t_(r.room), t_(r.mode), t_(r.kind), t_(r.range), t_(r.dir), num_(r.n), num_(r.ok)];
      }), start);
      ensureCols_(sh, 17);
      appendRows_(sh, 14, sessions.map(function (r) {
        return [num_(r.avg), num_(r.nm), r.pass === true ? '合格' : r.pass === false ? '不合格' : '', num_(r.gan)];
      }), start);
    }
    if (students.length) {
      const stu = ss.getSheetByName(TAB_STUDENTS);
      ensureCols_(stu, 21);
      upsertStudents_(stu, students, now);
    }

    if (batch) cache.put('b:' + batch, '1', 21600);
    return json_({ ok: true, answers: answers.length, sessions: sessions.length, students: students.length });
  } finally {
    lock.releaseLock();
  }
}

// 回答ログ・学習記録から、生徒IDが同じ行だけ取り出す（時刻はミリ秒の数にする）
function restore_(sid) {
  if (!/^[a-z0-9]{6,40}$/i.test(sid)) return { ok: false, reason: 'bad_sid' };
  const ss = SpreadsheetApp.getActive();
  const ms = function (v) { return v instanceof Date ? v.getTime() : Number(v) || 0; };
  const rowsOf = function (name, width) {
    const sh = ss.getSheetByName(name), last = sh ? nextRow_(sh) - 1 : 1;
    if (last < 2) return [];
    return sh.getRange(2, 1, last - 1, width).getValues().filter(function (r) { return String(r[2]) === sid; });
  };
  // 回答ログ：B 時刻, G モード, H 種類, I 範囲, J 方向, K 単語ID, N ○×, O 秒
  const answers = rowsOf(TAB_ANSWERS, 15).map(function (r) { return [ms(r[1]), r[6], r[7], r[8], r[9], String(r[10]), r[13] === '○' ? 1 : 0, Number(r[14]) || 0]; });
  // 学習記録：B 時刻, G モード, H 種類, I 範囲, J 方向, K 問題数, L 正解数, N 平均秒, O 新しく修得, P 合否, Q がんばり
  const sessions = rowsOf(TAB_SESSIONS, 17).map(function (r) { return [ms(r[1]), r[6], r[7], r[8], r[9], Number(r[10]) || 0, Number(r[11]) || 0, Number(r[13]) || 0, Number(r[14]) || 0, String(r[15] || ''), Number(r[16]) || 0]; });
  let student = null;
  const stu = ss.getSheetByName(TAB_STUDENTS), sl = stu ? nextRow_(stu) - 1 : 1;
  if (sl >= 2) {
    const v = stu.getRange(2, 1, sl - 1, 6).getValues().filter(function (r) { return String(r[0]) === sid; })[0];
    if (v) student = { name: String(v[1]), grade: String(v[2]), room: String(v[3]), created: ms(v[4]) };
  }
  return { ok: true, answers: answers, sessions: sessions, student: student };
}

// 生徒1人につき1行。生徒IDが同じ行を上書きし、なければ末尾に足す（Q・R列は見出しの式、S〜U列はがんばり）
function upsertStudents_(sh, students, now) {
  const last = nextRow_(sh) - 1;
  const ids = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  let next = last + 1;
  students.forEach(function (s) {
    const row = [t_(s.sid), t_(s.name), t_(s.grade), t_(s.room), date_(s.created), date_(s.last), num_(s.ej), num_(s.je), num_(s.vf), num_(s.cl),
      t_(s.range), t_(s.rangeM), t_(s.monster), num_(s.lv), num_(s.sp), now];
    const i = ids.indexOf(String(s.sid));
    const r = i >= 0 ? i + 2 : next++;
    if (i < 0) ids.push(String(s.sid));
    ensureRows_(sh, r);
    sh.getRange(r, 1, 1, row.length).setValues([row]);
    // がんばり（S〜U列）は、書けなくてもほかの記録を止めない
    try { sh.getRange(r, 19, 1, 3).setValues([[num_(s.gan), num_(s.gan14), num_(s.streak)]]); } catch (err) { console.warn(err); }
  });
}

// A列で最後の行を探す（式の列があっても正しく数えるため）
function nextRow_(sh) {
  if (sh.getMaxRows() < 2 || sh.getRange(2, 1).isBlank()) return 2;
  return sh.getRange(1, 1).getNextDataCell(SpreadsheetApp.Direction.DOWN).getRow() + 1;
}

function appendRows_(sh, col, rows, start) {
  if (!rows.length) return;
  const r = start || nextRow_(sh);
  ensureRows_(sh, r + rows.length - 1);
  sh.getRange(r, col, rows.length, rows[0].length).setValues(rows);
}

// 列が足りないときは足す（足りないまま書くと失敗して、同じ記録が何度も送り直されるため）
function ensureCols_(sh, lastCol) {
  const max = sh.getMaxColumns();
  if (lastCol > max) sh.insertColumnsAfter(max, lastCol - max);
}

function ensureRows_(sh, lastRow) {
  const max = sh.getMaxRows();
  if (lastRow > max) sh.insertRowsAfter(max, lastRow - max + 500);
}

// 文字は500字まで。= + - @ で始まる文字は式にならないよう ' を付ける
function t_(v) {
  const s = v == null ? '' : String(v).slice(0, 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function num_(v) { const n = Number(v); return isFinite(n) ? n : ''; }
function date_(v) { const n = Number(v); return n > 0 ? new Date(n) : ''; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
