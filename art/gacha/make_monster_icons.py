import math,random,numpy as np
from PIL import Image,ImageDraw,ImageFilter,ImageChops
R='.'
sheet=Image.open(f'{R}/art/gacha/icons_sheet.png').convert('RGBA')
rows=[(17,121,1219,310),(14,470,1224,309),(13,819,1225,314)]
def src_icon(row,col):
    x,y,w,h=rows[row];cw=w/4;cx=x+cw*(col+.5);cy=y+h/2;r=min(cw,h)/2
    return sheet.crop((round(cx-r),round(cy-r),round(cx+r),round(cy+r))).resize((512,512),Image.LANCZOS)
RIM={'N':src_icon(0,0),'R':src_icon(1,0),'SR':src_icon(2,0)}
# 銀のふちは元の絵がはみ出しているので、上の部分の断面をぐるっと回して作る
def sweep(img):
    a=np.array(img).astype(float);H=a.shape[0];c=H/2
    prof=[a[int(c-r)-0, int(c)] for r in range(int(c))]  # 上方向の断面
    prof=np.array([a[max(0,int(c-r)), int(c)-6:int(c)+6].mean(0) for r in range(int(c))])
    # 彩度が高い（中の絵の色）ところから内側は、銀の色で埋める
    sat=prof[:,:3].max(1)-prof[:,:3].min(1)
    k=next((i for i in range(int(c)-3,int(c*0.75),-1) if sat[i]>40),None)
    if k is not None: prof[:k+1]=prof[min(int(c)-1,k+5)]
    yy,xx=np.mgrid[0:H,0:H];rr=np.sqrt((xx-c+.5)**2+(yy-c+.5)**2).astype(int).clip(0,int(c)-1)
    out=prof[rr];return Image.fromarray(out.astype(np.uint8),'RGBA')
RIM['N']=sweep(RIM['N'])
S=512;C=S/2
def circ(r,blur=0):
    m=Image.new('L',(S*2,S*2),0);ImageDraw.Draw(m).ellipse((S-2*r,S-2*r,S+2*r,S+2*r),fill=255);m=m.resize((S,S),Image.LANCZOS)
    return m.filter(ImageFilter.GaussianBlur(blur)) if blur else m
OUT=circ(C-3);RIN=0.87*C;INN=circ(RIN+3)
COL={'fire':((255,214,150),(235,80,40)),'earth':((236,220,160),(140,110,60)),'thunder':((255,245,170),(240,170,20)),'water':((190,235,255),(40,120,230)),
 'wind':((210,255,210),(60,170,110)),'light':((255,255,235),(255,200,90)),'base':((255,225,240),(240,130,180)),'egg':((240,230,255),(160,130,230)),
 'a':((255,220,170),(220,90,40)),'b':((200,245,255),(60,140,220)),'c':((240,215,255),(150,80,220)),'night':((150,130,220),(40,20,90)),'sky':((220,245,255),(90,170,250))}
def badge(mon_path,ra,key,seed):
    c1,c2=COL[key];random.seed(seed)
    yy,xx=np.mgrid[0:S,0:S];d=np.sqrt((xx-C)**2+(yy-C*0.85)**2)/(RIN*1.15);d=np.clip(d,0,1)[...,None]
    bg=(np.array(c1)*(1-d)+np.array(c2)*d).astype(np.uint8);bg=Image.fromarray(bg,'RGB').convert('RGBA')
    # 光の筋
    rays=Image.new('L',(S,S),0);dr=ImageDraw.Draw(rays)
    for k in range(12):
        a=k*math.pi/6+random.uniform(-.1,.1);w=0.09
        dr.polygon([(C,C*0.85),(C+S*math.cos(a-w),C*0.85+S*math.sin(a-w)),(C+S*math.cos(a+w),C*0.85+S*math.sin(a+w))],fill=40)
    rays=rays.filter(ImageFilter.GaussianBlur(6));bg=Image.composite(Image.new('RGBA',(S,S),(255,255,255,255)),bg,rays)
    # キラキラ
    sp=Image.new('RGBA',(S,S),(0,0,0,0));ds=ImageDraw.Draw(sp)
    for k in range(10):
        ang=random.uniform(0,2*math.pi);rr=random.uniform(.55,.78)*RIN;x=C+rr*math.cos(ang);y=C+rr*math.sin(ang);s=random.uniform(6,13)
        ds.polygon([(x,y-s*2),(x+s*.35,y-s*.35),(x+s*2,y),(x+s*.35,y+s*.35),(x,y+s*2),(x-s*.35,y+s*.35),(x-s*2,y),(x-s*.35,y-s*.35)],fill=(255,255,255,220))
    bg.alpha_composite(sp)
    # モンスター
    m=Image.open(mon_path).convert('RGBA');m=m.crop(m.getbbox())
    box=RIN*1.62;k=min(box/m.width,box/m.height);m=m.resize((max(1,int(m.width*k)),max(1,int(m.height*k))),Image.LANCZOS)
    x=int(C-m.width/2);y=int(C+RIN*0.82-m.height)
    sh=Image.new('RGBA',(S,S),(0,0,0,0));ImageDraw.Draw(sh).ellipse((C-m.width*.38,C+RIN*0.70,C+m.width*.38,C+RIN*0.86),fill=(0,0,0,70));sh=sh.filter(ImageFilter.GaussianBlur(8));bg.alpha_composite(sh)
    # 白いふちどり
    al=m.split()[3];glow=Image.new('RGBA',m.size,(255,255,255,0));glow.putalpha(al.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(2)))
    bg.alpha_composite(glow,(x,y));bg.alpha_composite(m,(x,y))
    inner=Image.new('RGBA',(S,S),(0,0,0,0));inner.paste(bg,(0,0),INN)
    out=RIM[ra].copy();out.putalpha(ImageChops.multiply(out.split()[3] if out.mode=='RGBA' else OUT,OUT))
    ring=out.copy();ring.putalpha(ImageChops.subtract(OUT,circ(RIN-2)))
    res=Image.new('RGBA',(S,S),(0,0,0,0));res.alpha_composite(inner);res.alpha_composite(ring)
    return res.resize((256,256),Image.LANCZOS)
import json,sys
L=json.load(open('art/gacha/monster_icons.json'))
for i,(mid,f,ra,key) in enumerate(L):
    badge(f'{R}/public/monsters/{f}.webp',ra,key,i).save(f'{R}/public/gacha/{mid}.webp','WEBP',quality=88)
