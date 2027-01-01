# 生成橙子图标（原版：橙色圆角方块 + 白色橙子），CI 构建前运行
from PIL import Image, ImageDraw
import os
S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# 橙色圆角方块底（原版 #F97316 渐变到 #EA580C）
for y in range(S):
    t = y / S
    col = (int(251 + (234 - 251) * t), int(146 + (88 - 146) * t), int(60 + (12 - 60) * t), 255)
    d.line([(0, y), (S, y)], fill=col)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([32, 32, S - 32, S - 32], radius=220, fill=255)
img.putalpha(mask)
d = ImageDraw.Draw(img)
# 白色橙子果身
d.ellipse([272, 360, 752, 840], fill=(255, 255, 255, 255))
# 白色叶子（右上斜椭圆）
leaf = Image.new("RGBA", (460, 260), (0, 0, 0, 0))
ImageDraw.Draw(leaf).ellipse([10, 50, 450, 210], fill=(255, 255, 255, 255))
img.alpha_composite(leaf.rotate(-24, expand=True, resample=Image.BICUBIC), (470, 120))
here = os.path.dirname(os.path.abspath(__file__))
img.resize((256, 256), Image.LANCZOS).save(os.path.join(here, "orange.png"))
img.save(os.path.join(here, "orange.ico"),
         sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
