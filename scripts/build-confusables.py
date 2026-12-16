"""単語ごとの「迷いやすい誤答候補」をつくって public/confuse.json に書き出す。

使い方（words.json を作り直したあとに実行）:
  pip install rapidfuzz
  python3 scripts/build-confusables.py

出力: { 単語のid: [候補のid, ...] }（最大 CF_MAX 件、迷いやすい順）
アプリは出題のとき、この候補から誤答を優先して入れる（index.html の makeQ）。

選び方
- つづりが似ている英語（quiet / quite、bought / brought など）
- 日本語の意味に同じ漢字がある（速い / 早い、借りる / 貸す はちがう漢字なので入らない）
- 基本単語の分類が同じ（曜日どうし、家・身の回り など）・教科書の同じ単元
- 熟語・文は、同じ英単語を含むもの（look for / look at / look after）
- 品詞（基本単語の品詞、なければ日本語の形から推定）がそろうものだけ
- 正解と同じ意味（日本語の意味が1つでも重なる、同じ英語）は入れない
"""
import json, re, os, unicodedata
from collections import defaultdict
from rapidfuzz import fuzz

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W = json.load(open(os.path.join(ROOT, 'public', 'words.json'), encoding='utf-8'))
CF_MAX = 6

def nk(s):
    return unicodedata.normalize('NFKC', s).lower().strip()

def senses(ja):
    ja = re.sub(r'[（(\[［][^）)\]］]*[）)\]］]', '', unicodedata.normalize('NFKC', ja))
    ja = ja.replace('〜', '').replace('~', '')
    out = set()
    for x in re.split(r'[、,;；/／・]', ja):
        x = re.sub(r'^(を|に|が|と|で|へ|から|より)', '', x.strip())
        if x:
            out.add(x)
    return out

KANJI = re.compile(r'[一-鿿]')
def kanji(ja):
    return set(KANJI.findall(ja))

def guess_pos(it):
    if it.get('pos'):
        p = it['pos']
        return '動' if '動' in p else '形' if '形' in p else '副' if '副' in p else '名' if '名' in p else p[:1]
    s = sorted(senses(it['ja']), key=len)
    if not s:
        return None
    j = s[0]
    if re.search(r'(する|[うくすつぬむぶぐる])$', j):
        return '動'
    if re.search(r'(い|な|の)$', j) and len(j) >= 2:
        return '形'
    if re.search(r'(に|く|と)$', j) and len(j) >= 2:
        return '副'
    return '名'

items = [x for x in W if x['g'] != '変化' and x.get('en') and x.get('ja')]
# 教科書の単語にも、同じ英語の基本単語の品詞・分類を借りる
basic = {}
for x in items:
    if x['g'] == '基本':
        basic.setdefault(nk(x['en']), x)
for x in items:
    b = basic.get(nk(x['en']))
    x['_pos'] = (b and b.get('pos') and guess_pos(b)) or guess_pos(x)
    x['_c'] = x.get('c') or (b and b.get('c'))
    x['_s'] = senses(x['ja'])
    x['_k'] = kanji(x['ja'])
    x['_en'] = nk(x['en'])
    x['_tok'] = set(re.findall(r"[a-z']+", x['_en']))
    x['_kind'] = 'w' if (x.get('k') in (None, 'w') and ' ' not in x['_en']) else 'p'

byk = defaultdict(list)
for x in items:
    byk[x['_kind']].append(x)
by_kanji = defaultdict(list)
for x in items:
    for c in x['_k']:
        by_kanji[(x['_kind'], c)].append(x)
by_tok = defaultdict(list)
STOP = {'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'is', 'are', 'be', 'i', 'you', 'it', 'my', 'your', "i'm", 'do', 'with', 'and'}
for x in items:
    if x['_kind'] == 'p':
        for t in x['_tok'] - STOP:
            by_tok[t].append(x)
by_c = defaultdict(list)
for x in items:
    if x['_c']:
        by_c[(x['_kind'], x['_c'])].append(x)

def same_meaning(a, b):
    if a['_en'] == b['_en'] or a['_s'] & b['_s']:
        return True
    # 「大きい」と「大きな」のように、漢字が同じで送りがなだけ違うものも同じ意味とみなす
    sa = {re.sub(r'[ぁ-んA-Za-z]+$', '', s) or s for s in a['_s']}
    sb = {re.sub(r'[ぁ-んA-Za-z]+$', '', s) or s for s in b['_s']}
    return bool({s for s in sa if len(s) >= 1} & {s for s in sb if len(s) >= 1})

out = {}
seen_en = {}
for x in items:
    cand = {}
    pool = byk[x['_kind']]
    # つづりが似ている（単語どうし）
    if x['_kind'] == 'w' and len(x['_en']) >= 3:
        for y in pool:
            if abs(len(y['_en']) - len(x['_en'])) > 3:
                continue
            r = fuzz.ratio(x['_en'], y['_en'])
            if r >= 60:
                cand[id(y)] = [y, (r - 55) / 45 * 2.2]
    # 熟語・文：同じ単語を含む
    if x['_kind'] == 'p':
        for t in x['_tok'] - STOP:
            for y in by_tok[t]:
                r = fuzz.ratio(x['_en'], y['_en'])
                cand.setdefault(id(y), [y, 0])[1] += 0.9 + max(0, r - 50) / 50
    # 日本語の意味に同じ漢字がある
    for c in x['_k']:
        for y in by_kanji[(x['_kind'], c)]:
            j = len(x['_k'] & y['_k']) / max(1, len(x['_k'] | y['_k']))
            e = cand.setdefault(id(y), [y, 0])
            e[1] = max(e[1], e[1] + 1.2 * j) if e[1] else 1.2 * j
    # 分類が同じ（基本単語）
    if x['_c']:
        for y in by_c[(x['_kind'], x['_c'])]:
            cand.setdefault(id(y), [y, 0])[1] += 0.7
    res = []
    for y, sc in cand.values():
        if y is x or same_meaning(x, y):
            continue
        if x['_pos'] and y['_pos'] and x['_pos'] != y['_pos']:
            continue
        if x.get('u') and y.get('u') == x.get('u') and y['g'] == x['g']:
            sc += 0.4
        # 日本語の長さが大きくちがうと、すぐ見分けがつくので少し下げる
        lj = abs(len(x['ja']) - len(y['ja']))
        sc -= 0.08 * max(0, lj - 3)
        if sc >= 0.9:
            res.append((sc, y))
    res.sort(key=lambda t: -t[0])
    ids, ens = [], set()
    for sc, y in res:
        if y['_en'] in ens:
            continue
        ens.add(y['_en'])
        ids.append(y['i'])
        if len(ids) >= CF_MAX:
            break
    if ids:
        out[x['i']] = ids

json.dump(out, open(os.path.join(ROOT, 'public', 'confuse.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(f'{len(out)} / {len(items)} 語に候補をつけました')
