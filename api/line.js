// LINE の Webhook（英単語トレーニング用の公式アカウント）
// Webhook URL: https://english-stady.vercel.app/api/line
// 環境変数: LINE_CHANNEL_SECRET・LINE_CHANNEL_ACCESS_TOKEN・ANTHROPIC_API_KEY（任意）・Upstash for Redis
// つなぎ方：アプリの「LINEとつなぐ」で出る6けたの番号を、生徒がこのアカウントに送る → line:<LINEのユーザーID> = 生徒id
// リッチメニュー：「次なにやる？」「今週の記録」「ランキング」(テキスト)・「アプリを開く」(リンク)
import { redis, lineSigOk, reply, suggest, summarize, studentOf, storeReady, APP_URL } from './_lib.js';
import { rankRows, ranked } from './_rank.js';

async function rawBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}
const HOWTO = '英単語トレーニングとつなぐには、アプリのホームにある「LINEとつなぐ」を押して、出てきた6けたの番号をこのトークに送ってください。';

async function linked(uid) { return redis(['GET', `line:${uid}`]); }

async function handle(ev) {
  const uid = ev.source && ev.source.userId;
  if (!uid || !ev.replyToken) return;
  if (ev.type === 'follow') return reply(ev.replyToken, `友だち追加ありがとうございます！\n${HOWTO}`);
  let cmd = null;
  if (ev.type === 'postback') cmd = ev.postback && ev.postback.data;
  if (ev.type === 'message' && ev.message.type === 'text') {
    const t = ev.message.text.trim().normalize('NFKC');
    if (/^\d{6}$/.test(t)) {
      const id = await redis(['GET', `lc:${t}`]);
      if (!id) return reply(ev.replyToken, '番号が見つかりません。アプリで「LINEとつなぐ」をもう一度押して、新しい番号を送ってください（番号は10分で使えなくなります）。');
      const old = await redis(['GET', `lu:${id}`]);
      if (old && old !== uid) await redis(['DEL', `line:${old}`]);
      await redis(['SET', `line:${uid}`, id]);
      await redis(['SET', `lu:${id}`, uid]);
      await redis(['DEL', `lc:${t}`]);
      const s = await studentOf(id);
      return reply(ev.replyToken, `${s ? s.name + 'さんと' : ''}つながりました！\n週に2〜3回、学習の様子から「次にやること」を届けます。下のメニューの「次なにやる？」でも、いつでも聞けます。`);
    }
    if (/次|なにやる|何やる/.test(t)) cmd = 'next';
    else if (/ランキング|順位/.test(t)) cmd = 'rank';
    else if (/記録|今週/.test(t)) cmd = 'week';
    else if (/解除|やめる/.test(t)) cmd = 'unlink';
  }
  if (!cmd) return reply(ev.replyToken, 'メニューの「次なにやる？」「今週の記録」「ランキング」から選んでください。');
  const id = await linked(uid);
  if (!id) return reply(ev.replyToken, HOWTO);
  if (cmd === 'unlink') {
    await redis(['DEL', `line:${uid}`, `lu:${id}`]);
    return reply(ev.replyToken, 'つながりを解除しました。またつなぐときは、アプリの「LINEとつなぐ」から番号を送ってください。');
  }
  if (cmd === 'rank') return reply(ev.replyToken, await rankText(id));
  const s = await studentOf(id);
  if (!s) return reply(ev.replyToken, 'まだ学習の記録がサーバーにありません。アプリで学習してから、もう一度聞いてください。');
  if (cmd === 'week') {
    const m = await summarize(s);
    const lines = [`【${s.name}さんの今週の記録】`, `学習した日：${m.days7}日`, `答えた問題：${m.answers7}問${m.correct7 != null ? `（正解率${m.correct7}%）` : ''}`, `修得した単語：${m.mastered}語`];
    if (m.course) lines.push(`${m.course.grade}コース：${m.course.done}/${m.course.total}語`);
    if (m.weak.length) lines.push(`まちがいが多い単語：${m.weak.slice(0, 3).map((x) => x.replace(/×\d+$/, '')).join('、')}`);
    return reply(ev.replyToken, lines.join('\n'));
  }
  const text = await suggest(s, 'next');
  return reply(ev.replyToken, { type: 'text', text: `${s.name}さん、${text}`, quickReply: { items: [{ type: 'action', action: { type: 'uri', label: 'アプリを開く', uri: APP_URL } }] } });
}

// LINE で返すランキング：同じ学年の「今週の修得数」上位5人と、自分の順位（今週・累計）
async function rankText(id) {
  const { rows } = rankRows(await redis(['HGETALL', 'rk']), id);
  const me = rows.find((r) => r.me);
  if (!me) return { type: 'text', text: 'まだランキングに入っていません。アプリで学習すると、次から入ります。', quickReply: openApp('rank') };
  const g = me.grade ? rows.filter((r) => r.grade === me.grade) : rows;
  const wk = ranked(g, 'wn'), tm = ranked(g, 'tm');
  const mine = (a) => { const r = a.find((x) => x.me); return r ? `${r.rank}位` : 'まだ0語'; };
  const lines = [`【${me.grade || '全員'}のランキング・今週の修得数】`];
  if (wk.length) for (const r of wk.slice(0, 5)) lines.push(`${r.rank}位 ${r.nick}${r.me ? '（あなた）' : ''} ${r.wn}語`);
  else lines.push('今週はまだだれも修得していません。一番のりをねらおう！');
  lines.push('', `あなた（${me.nick}）`, `今週：${mine(wk)}（${me.wn}語）`, `累計：${mine(tm)}（${me.tm}語）`);
  return { type: 'text', text: lines.join('\n'), quickReply: openApp('rank', 'くわしく見る') };
}
const openApp = (v, label = 'アプリを開く') => ({ items: [{ type: 'action', action: { type: 'uri', label, uri: `${APP_URL}/?v=${v}` } }] });

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).json({ ok: true, ready: Boolean(process.env.LINE_CHANNEL_SECRET && process.env.LINE_CHANNEL_ACCESS_TOKEN && storeReady()) });
  const raw = await rawBody(req);
  if (!lineSigOk(raw, req.headers['x-line-signature'])) return res.status(401).json({ ok: false });
  let body = {};
  try { body = JSON.parse(raw.toString('utf8')); } catch {}
  await Promise.all((body.events || []).map((ev) => handle(ev).catch((e) => console.error('line event', e))));
  return res.status(200).json({ ok: true });
}

export const config = { api: { bodyParser: false } };
