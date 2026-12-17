// 週3回（月・水・金 18:00 日本時間）、LINE とつないだ生徒に「次の学習の提案」を送る（vercel.json の crons）
// Vercel は CRON_SECRET を設定すると Authorization: Bearer <CRON_SECRET> をつけて呼ぶ
// 送る通数は LINE の料金プランの無料メッセージ数に入る（無料プランは月200通まで）
import { redis, push, suggest, studentOf, APP_URL } from './_lib.js';

export default async function handler(req, res) {
  const sec = process.env.CRON_SECRET;
  if (!sec || req.headers.authorization !== `Bearer ${sec}`) return res.status(401).json({ ok: false });
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return res.status(503).json({ ok: false, reason: 'not_configured' });
  let cursor = '0', ids = [];
  do {
    const [next, keys] = await redis(['SCAN', cursor, 'MATCH', 'lu:*', 'COUNT', '200']);
    cursor = next;
    ids.push(...keys.map((k) => k.slice(3)));
  } while (cursor !== '0' && ids.length < 2000);
  let sent = 0, failed = 0;
  for (const id of ids) {
    try {
      const [uid, s] = await Promise.all([redis(['GET', `lu:${id}`]), studentOf(id)]);
      if (!uid || !s) continue;
      const text = await suggest(s, 'next');
      await push(uid, { type: 'text', text: `${s.name}さん、${text}`, quickReply: { items: [{ type: 'action', action: { type: 'uri', label: 'アプリを開く', uri: APP_URL } }] } });
      sent++;
    } catch (e) {
      failed++;
      console.error('line-cron', id, e.message);
    }
  }
  return res.status(200).json({ ok: true, students: ids.length, sent, failed });
}
