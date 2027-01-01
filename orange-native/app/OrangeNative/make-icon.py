# 生成橙子图标（深色影院底+橙色渐变果+绿叶），CI 构建前运行
from PIL import Image, ImageDraw, ImageFilter
import os
S=1024; img=Image.new("RGBA",(S,S),(0,0,0,0)); d=ImageDraw.Draw(img)
d.rounded_rectangle([32,32,S-32,S-32],radius=220,fill=(18,18,24,255),outline=(46,46,58,255),width=4)
cx,cy,r=512,560,330
for i in range(r,0,-2):
    t=i/r; col=(int(245+10*(1-t)),int(95+75*(1-t)),int(20+50*(1-t)),255)
    d.ellipse([cx-i,cy-i,cx+i,cy+i],fill=col)
leaf=Image.new("RGBA",(420,240),(0,0,0,0)); ld=ImageDraw.Draw(leaf)
ld.ellipse([10,40,410,200],fill=(52,199,123,255))
ld.line([60,155,360,85],fill=(28,140,80,255),width=9)
img.alpha_composite(leaf.rotate(-28,expand=True,resample=Image.BICUBIC),(500,95))
d=ImageDraw.Draw(img); d.rounded_rectangle([498,205,532,300],radius=16,fill=(120,72,30,255))
hl=Image.new("RGBA",(S,S),(0,0,0,0)); ImageDraw.Draw(hl).ellipse([300,330,520,520],fill=(255,255,255,70))
img.alpha_composite(hl.filter(ImageFilter.GaussianBlur(45)))
here=os.path.dirname(os.path.abspath(__file__))
img.resize((256,256),Image.LANCZOS).save(os.path.join(here,"orange.png"))
img.save(os.path.join(here,"orange.ico"),sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
