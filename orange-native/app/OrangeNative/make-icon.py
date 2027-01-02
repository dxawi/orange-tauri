# 生成橙子图标（按原版一个橙子：橙色圆角方块 + 白色橙子带叶柄），CI 构建前运行
from PIL import Image, ImageDraw
import os

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# 橙色渐变底（原版 #FB923C -> #EA580C）
for y in range(S):
    t = y / S
    col = (int(251 + (234 - 251) * t), int(146 + (88 - 146) * t), int(60 + (12 - 60) * t), 255)
    d.line([(0, y), (S, y)], fill=col)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([8, 8, S - 8, S - 8], radius=235, fill=255)
img.putalpha(mask)
d = ImageDraw.Draw(img)
W = (255, 255, 255, 255)


def bez(p0, p1, p2, n=40):
    pts = []
    for i in range(n + 1):
        t = i / n
        x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t ** 2 * p2[0]
        y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t ** 2 * p2[1]
        pts.append((x, y))
    return pts


# 叶子：尖叶形（上缘弧到叶尖，下缘弧回叶基，内侧留一道叶脉缺口）
leaf = (bez((548, 338), (620, 205), (798, 208)) +
        bez((798, 208), (760, 338), (612, 382)) +
        bez((612, 382), (640, 318), (548, 338)))
d.polygon(leaf, fill=W)
# 果柄：微弯粗线
stem = bez((512, 372), (505, 300), (468, 272))
for x, y in stem:
    d.ellipse([x - 18, y - 18, x + 18, y + 18], fill=W)
# 果身：正圆白橙子（原版位置偏下居中）
d.ellipse([258, 338, 766, 846], fill=W)

here = os.path.dirname(os.path.abspath(__file__))
img.resize((256, 256), Image.LANCZOS).save(os.path.join(here, "orange.png"))
img.save(os.path.join(here, "orange.ico"),
         sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
