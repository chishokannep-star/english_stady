// LINE のリッチメニューをつくる（管理者が職員画面のボタンから1回だけ呼ぶ。作り直しもこれでできる）
// 画像：public/line/richmenu.png（2500×843、左から「次なにやる？」「今週の記録」「アプリを開く」）
import { lineApi, APP_URL, LINE_TOKEN } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  if (!process.env.ADMIN_KEY || !b || b.key !== process.env.ADMIN_KEY) return res.status(403).json({ ok: false, reason: 'auth' });
  if (!LINE_TOKEN) return res.status(503).json({ ok: false, reason: 'not_configured' });
  try {
    // 前につくったメニューは消す
    const old = await lineApi('/v2/bot/richmenu/list', null, 'GET');
    for (const m of (old && old.richmenus) || []) await lineApi(`/v2/bot/richmenu/${m.richMenuId}`, null, 'DELETE');
    const w = Math.floor(2500 / 3);
    const menu = await lineApi('/v2/bot/richmenu', {
      size: { width: 2500, height: 843 }, selected: true, name: '英単語トレーニング', chatBarText: 'メニュー',
      areas: [
        { bounds: { x: 0, y: 0, width: w, height: 843 }, action: { type: 'postback', data: 'next', displayText: '次なにやる？' } },
        { bounds: { x: w, y: 0, width: w, height: 843 }, action: { type: 'postback', data: 'week', displayText: '今週の記録' } },
        { bounds: { x: w * 2, y: 0, width: 2500 - w * 2, height: 843 }, action: { type: 'uri', uri: APP_URL } },
      ],
    });
    const img = Buffer.from(await (await fetch(`${APP_URL}/line/richmenu.png`)).arrayBuffer());
    const up = await fetch(`https://api-data.line.me/v2/bot/richmenu/${menu.richMenuId}/content`, { method: 'POST', headers: { Authorization: `Bearer ${LINE_TOKEN}`, 'Content-Type': 'image/png' }, body: img });
    if (!up.ok) throw new Error(`upload ${up.status} ${await up.text()}`);
    await lineApi(`/v2/bot/user/all/richmenu/${menu.richMenuId}`, null, 'POST');
    return res.status(200).json({ ok: true, richMenuId: menu.richMenuId });
  } catch (e) {
    return res.status(502).json({ ok: false, reason: 'line', detail: String(e.message).slice(0, 300) });
  }
}
