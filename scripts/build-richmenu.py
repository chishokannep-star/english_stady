# LINE リッチメニューの画像（2500×1686・大・4分割）をつくる
#   python3 scripts/build-richmenu.py  → public/line/richmenu.png
# 並び：左上 次なにやる？ / 右上 今週の記録 / 左下 ランキング / 右下 アプリを開く
from PIL import Image, ImageDraw, ImageFont

W, H, S = 2500, 1686, 2  # S 倍で描いて縮める（ふちをなめらかにする）
BOLD = '/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc'
MED = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
TILES = [
    ('次なにやる？', 'AIが次の学習を提案', '#f2843a'),
    ('今週の記録', '学習した日・問題数', '#3b7bf0'),
    ('ランキング', '修得数・モンスターLv', '#8a5cf0'),
    ('アプリを開く', '英単語トレーニング', '#22a866'),
]
img = Image.new('RGB', (W * S, H * S), '#f4f1ea')
d = ImageDraw.Draw(img)
big = ImageFont.truetype(BOLD, 150 * S, index=0)
small = ImageFont.truetype(MED, 70 * S, index=0)
gap, cw, ch = 36 * S, W * S // 2, H * S // 2
for i, (t, sub, col) in enumerate(TILES):
    x0, y0 = (i % 2) * cw, (i // 2) * ch
    box = (x0 + gap, y0 + gap, x0 + cw - gap // 2 if i % 2 == 0 else x0 + cw - gap, y0 + ch - gap // 2 if i < 2 else y0 + ch - gap)
    if i % 2 == 1: box = (x0 + gap // 2, box[1], box[2], box[3])
    if i >= 2: box = (box[0], y0 + gap // 2, box[2], box[3])
    d.rounded_rectangle(box, radius=70 * S, fill=col)
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    d.text((cx, cy - 40 * S), t, font=big, fill='white', anchor='mm')
    d.text((cx, cy + 115 * S), sub, font=small, fill='white', anchor='mm')
img.resize((W, H), Image.LANCZOS).save('public/line/richmenu.png')
print('public/line/richmenu.png')
