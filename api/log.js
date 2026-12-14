// 生徒の端末から届いた学習の記録を、スプレッドシートの Apps Script へ中継する。
// Apps Script の合言葉（LOG_SCRIPT_TOKEN）をブラウザに出さないために、ここを通す。
// Vercel の環境変数: LOG_SCRIPT_URL（Apps Script の …/exec）、LOG_SCRIPT_TOKEN（スクリプト プロパティの TOKEN と同じ値）
export default async function handler(req, res) {
  const url = process.env.LOG_SCRIPT_URL;
  const token = process.env.LOG_SCRIPT_TOKEN;
  // アプリは起動時に GET して、送ってよいか（設定が済んでいるか）を確かめる
  if (req.method === 'GET') return res.status(200).json({ ok: true, ready: Boolean(url && token) });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method' });
  if (!url || !token) return res.status(503).json({ ok: false, reason: 'not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== 'object') return res.status(400).json({ ok: false, reason: 'bad_request' });
  const list = (a, n) => (Array.isArray(a) ? a.slice(0, n) : []);
  const payload = {
    token,
    batch: String(body.batch || '').slice(0, 64),
    answers: list(body.answers, 1000),
    sessions: list(body.sessions, 200),
    students: list(body.students, 50),
  };
  try {
    // Apps Script は POST のあと別のアドレスへ転送して結果を返すので、転送をたどる
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) return res.status(502).json({ ok: false, reason: (j && j.reason) || 'script_error' });
    return res.status(200).json(j);
  } catch {
    return res.status(502).json({ ok: false, reason: 'script_unreachable' });
  }
}
