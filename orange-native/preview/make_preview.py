from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, math, random
OUT=os.path.dirname(os.path.abspath(__file__))
REG="/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
BOLD="/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
def F(s,b=False):
    try: return ImageFont.truetype(BOLD if b else REG,s)
    except: return ImageFont.truetype(REG,s)
W,H=1600,900
BG=(18,19,23); PANEL=(28,30,36); CARD=(36,38,46); TXT=(245,245,247); MUT=(160,163,173); ORG=(255,122,26); LINE=(52,55,64)
def rr(d,box,r,fill=None,outline=None,width=1): d.rounded_rectangle(box,radius=r,fill=fill,outline=outline,width=width)
def grad(w,h,c1,c2,diag=True):
    im=Image.new("RGB",(w,h))
    px=im.load()
    for y in range(h):
        for x in range(w):
            t=((x/w)+(y/h))/2 if diag else y/h
            px[x,y]=tuple(int(c1[i]+(c2[i]-c1[i])*t) for i in range(3))
    return im
def paste_grad(base,box,c1,c2,r=16):
    x0,y0,x1,y1=box; g=grad(x1-x0,y1-y0,c1,c2)
    m=Image.new("L",(x1-x0,y1-y0),0); ImageDraw.Draw(m).rounded_rectangle([0,0,x1-x0-1,y1-y0-1],radius=r,fill=255)
    base.paste(g,(x0,y0),m)
def sidebar(d,active):
    d.rectangle([0,0,228,H],fill=(22,23,28))
    d.ellipse([28,26,66,64],fill=ORG); d.ellipse([42,34,52,44],fill=(255,220,190))
    d.text((78,32),"一个橙子",font=F(26,True),fill=TXT)
    items=["首页","电影","剧集","综艺","动漫","收藏","历史","设置"]
    y=110
    for it in items:
        if it==active: rr(d,[16,y,212,y+48],10,fill=(58,38,24)); d.rectangle([16,y+10,20,y+38],fill=ORG)
        d.text((52,y+9),it,font=F(21,it==active),fill=ORG if it==active else (210,212,218))
        y+=58
    d.text((28,H-52),"原生版 · 零 WebView",font=F(15),fill=MUT)
def topbar(d):
    rr(d,[268,26,980,74],24,fill=PANEL,outline=LINE)
    d.text((296,38),"搜索影片（多站）",font=F(19),fill=MUT)
    rr(d,[1210,26,1400,74],24,fill=PANEL,outline=LINE); d.text((1240,38),"[影视]剧踪影院",font=F(18),fill=TXT)
    d.text((1470,34),"—  □  ✕",font=F(20),fill=MUT)
def poster(base,d,box,title,sub,c1,c2):
    paste_grad(base,box,c1,c2,14)
    x0,y0,x1,y1=box
    # abstract shapes
    dd=ImageDraw.Draw(base,'RGBA')
    dd.ellipse([x1-110,y0+18,x1-18,y0+110],fill=(255,255,255,38))
    dd.polygon([(x0,y1),(x0+90,y0+90),(x0+170,y1)],fill=(0,0,0,55))
    d.text((x0+16,y1-72),title,font=F(24,True),fill=TXT)
    d.text((x0+16,y1-36),sub,font=F(16),fill=(225,227,232))

# HOME
im=Image.new("RGB",(W,H),BG); d=ImageDraw.Draw(im,'RGBA'); sidebar(d,"首页"); topbar(d)
paste_grad(im,[268,96,1560,500],(24,52,74),(112,54,38),20)
d=ImageDraw.Draw(im,'RGBA')
for i in range(7): d.ellipse([900+i*70,120+((i*53)%180),1050+i*70,270+((i*53)%180)],fill=(255,255,255,16))
d.polygon([(268,500),(760,210),(1120,500)],fill=(8,18,28,120))
d.polygon([(760,500),(1220,180),(1560,500)],fill=(20,10,8,110))
d.text((316,300),"新聊斋",font=F(64,True),fill=TXT)
d.text((320,382),"更新至 35 集 · 2026 · 中国大陆",font=F(22),fill=(230,232,238))
d.text((320,418),"市井民间，奇诡异现。人妖神鬼通世故，花木鸟兽皆有灵。",font=F(20),fill=(215,218,226))
rr(d,[320,452,470,496],22,fill=ORG); d.text((352,460),"▶  立即观看",font=F(20,True),fill=(255,255,255))
for i in range(4): d.ellipse([1440+i*24,462,1452+i*24,474],fill=ORG if i==0 else (255,255,255,120))
d.text((268,528),"热播",font=F(30,True),fill=TXT)
cards=[("新聊斋","更新至35集",(38,74,96),(126,62,44)),("粽邪4","1080P",(54,40,86),(150,84,40)),("我叫白小飞","剧情片",(26,84,72),(70,110,160)),("长安的荔枝","电影",(120,64,32),(54,44,90)),("凡人修仙传","更新中",(30,60,110),(40,120,90)),("唐朝诡事录","剧集",(90,36,50),(160,96,44))]
x=268
for t,s,c1,c2 in cards:
    poster(im,d,[x,580,x+196,852],t,s,c1,c2); x+=216
im.save(f"{OUT}/01-home.png")

# DETAIL
im=Image.new("RGB",(W,H),BG); d=ImageDraw.Draw(im,'RGBA'); sidebar(d,"剧集"); topbar(d)
paste_grad(im,[268,96,1560,430],(24,52,74),(112,54,38),20); d=ImageDraw.Draw(im,'RGBA')
d.polygon([(268,430),(800,150),(1180,430)],fill=(8,18,28,120))
poster(im,d,[316,150,512,424],"新聊斋","2026 · 剧集",(38,74,96),(126,62,44))
d.text((552,168),"新聊斋",font=F(52,True),fill=TXT)
d.text((556,238),"2026 · 中国大陆 · 国产剧 · 主演 张淼怡",font=F(21),fill=(225,228,235))
d.text((556,282),"市井民间，奇诡异现。人妖神鬼通世故，\n花木鸟兽皆有灵。一卷《新聊斋》，断！",font=F(21),fill=(210,213,221),spacing=8)
rr(d,[556,356,736,408],24,fill=ORG); d.text((600,366),"▶  播放第9集",font=F(21,True),fill=(255,255,255))
rr(d,[756,356,900,408],24,fill=(255,255,255,28),outline=LINE); d.text((798,366),"☆ 收藏",font=F(21),fill=TXT)
d.text((268,462),"选集",font=F(28,True),fill=TXT); d.text((1180,470),"线路：剧踪独家[热播X]",font=F(19),fill=MUT)
for r in range(3):
    for c in range(8):
        n=r*8+c+1; x=268+c*162; y=512+r*86
        sel=(n==9)
        rr(d,[x,y,x+142,y+64],12,fill=ORG if sel else CARD,outline=None if sel else LINE)
        label=f"第{n:02d}集"; tw=d.textlength(label,font=F(20,sel))
        d.text((x+(142-tw)/2,y+17),label,font=F(20,sel),fill=(255,255,255) if sel else TXT)
d.text((268,786),"长按海报可多站搜索 · 历史只显示当前配置",font=F(18),fill=MUT)
im.save(f"{OUT}/02-detail.png")

# PLAYER
im=Image.new("RGB",(W,H),(8,9,12)); paste_grad(im,[0,0,W,H],(16,38,56),(74,36,28),0); d=ImageDraw.Draw(im,'RGBA')
d.polygon([(0,H),(620,260),(1080,H)],fill=(6,14,22,150)); d.polygon([(700,H),(1240,220),(1600,H)],fill=(18,8,6,140))
for i in range(6): d.ellipse([180+i*210,110+((i*71)%160),330+i*210,260+((i*71)%160)],fill=(255,255,255,14))
# top overlay
d.rectangle([0,0,W,86],fill=(0,0,0,110))
d.text((36,28),"←  新聊斋 · 第09集",font=F(25,True),fill=TXT)
d.text((1180,30),"1920×960   倍速 1x   选集   小窗   全屏",font=F(20),fill=TXT)
# center pause hint
d.ellipse([736,366,864,494],fill=(0,0,0,90),outline=(255,255,255,90),width=2)
d.polygon([(782,404),(782,456),(828,430)],fill=(255,255,255,220))
# bottom
d.rectangle([0,H-118,W,H],fill=(0,0,0,130))
rr(d,[36,H-92,1564,H-86],3,fill=(255,255,255,70)); rr(d,[36,H-92,820,H-86],3,fill=ORG); d.ellipse([808,H-99,834,H-73],fill=(255,255,255))
d.text((36,H-62),"||   20:28 / 44:39        上一集    下一集",font=F(22),fill=TXT)
d.text((1120,H-62),"片头 0:00   片尾 0:00   音量",font=F(21),fill=TXT)
d.text((36,110),"原生 libmpv 播放 · 硬解 · 缓存状态真实可观测",font=F(18),fill=(235,238,244))
im.save(f"{OUT}/03-player.png")
print("done")
