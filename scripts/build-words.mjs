// 単語データ（public/words.json）を、智翔館アプリ（meeting_support）の英語データから作り直す。
// 使い方: npm run words        （meeting_support が隣のフォルダにあるとき）
//         node --experimental-strip-types scripts/build-words.mjs <meeting_support のフォルダ>
// 元データ: meeting_support/lib/english/data/{chu1,chu2,chu3,basic}.ts
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const repo = resolve(process.argv[2] ?? '../meeting_support');
const load = (f) => import(pathToFileURL(resolve(repo, 'lib/english/data', f)).href);
const { CHU1 } = await load('chu1.ts');
const { CHU2 } = await load('chu2.ts');
const { CHU3 } = await load('chu3.ts');
const { BASIC_WORDS, IRREGULAR_VERBS } = await load('basic.ts');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BIG = ['hundred', 'thousand', 'million', 'billion'];
const HYPHEN_WORDS = ['e-mail', 'T-shirt', 'eco-friendly', 'human-shaped', 'two-way', 'well-rounded', 'well-balanced'];

// 語の種類（選択肢を似た形のものから選ぶのに使う）: f=変化形の並び(go-went) s=文 p=句 w=単語
function kind(en) {
  if (/^[A-Za-z']+(-[A-Za-z']+)+$/.test(en) && !HYPHEN_WORDS.includes(en)) return 'f';
  if (/[.?!]$/.test(en) && en !== 'U.S.') return 's';
  if (en.includes(' ') || en.includes('～')) return 'p';
  return 'w';
}

const recs = [];
for (const book of [CHU1, CHU2, CHU3]) {
  const g = book.grade;
  book.units.forEach((u, ui) => u.sections.forEach((s, si) => s.words.forEach((w, wi) => {
    const r = { i: `${g[1]}-${ui}-${si}-${wi}`, g, u: u.unit, ut: u.title, s: s.id, st: w.star ? 1 : 0, en: w.en, ja: w.ja, p: w.pron, k: kind(w.en) };
    if (s.id === '教科書本文') r.tx = 1;
    recs.push(r);
  })));
}
for (const w of BASIC_WORDS) {
  const gr = [];
  if (DAYS.includes(w.en)) gr.push('曜日');
  if (MONTHS.includes(w.en)) gr.push('月');
  if (w.category === '基数' || BIG.includes(w.en)) gr.push('数字');
  if (/番目/.test(w.ja)) gr.push('序数');
  if (w.conj === '不規則') gr.push('不規則動詞（意味）');
  if (w.conj === '規則') gr.push('規則動詞');
  if (w.conj === '助動詞') gr.push('助動詞');
  const r = { i: `B${w.no}`, g: '基本', c: w.category, lv: w.level, pos: w.pos, en: w.en, ja: w.ja, k: kind(w.en) };
  if (gr.length) r.gr = gr;
  recs.push(r);
}
for (const v of IRREGULAR_VERBS) recs.push({ i: `V${v.no}`, g: '変化', en: v.base, past: v.past, pp: v.pp, ja: v.ja, lv: v.level });

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../public/words.json');
writeFileSync(out, '[\n' + recs.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
console.log(`${recs.length}件を書き出しました: ${out}`);
