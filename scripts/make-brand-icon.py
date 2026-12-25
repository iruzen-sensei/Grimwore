#!/usr/bin/env python3
"""Draws the default brand/icon.png (1024x1024) until the user drops one of their own:
a dark indigo-to-violet radial night with a bold G and a single accent dot - the dot is the
light the app's own name (hibiki: an echo) plays back. Full-bleed on purpose: the Android
adaptive mask and the Windows .ico both crop from the edges."""
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SIZE = 1024
img = Image.new("RGB", (SIZE, SIZE), (18, 18, 28))
draw = ImageDraw.Draw(img)

# Two soft light pools (indigo upper-left, violet lower-right), then a fine vignette.
pools = Image.new("RGB", (SIZE, SIZE), 0)
pool_draw = ImageDraw.Draw(pools)
for cx, cy, r, color in [(330, 300, 620, (38, 34, 92)), (730, 780, 680, (64, 32, 110))]:
    for i in range(r, 0, -4):
        t = i / r
        shade = tuple(int(c * (1 - t) ** 2) for c in color)
        pool_draw.ellipse([cx - i, cy - i, cx + i, cy + i], fill=shade)
img = Image.blend(img, Image.new("RGB", (SIZE, SIZE), (16, 16, 24)), 0.25)
img = Image.blend(img, pools.filter(ImageFilter.GaussianBlur(60)), 0.85)

# The glyph: as big as fits with breathing room, with a soft glow behind it.
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 620)
glow = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(glow).text((SIZE / 2, SIZE / 2), "G", font=font, anchor="mm", fill=140)
glow = glow.filter(ImageFilter.GaussianBlur(48))
img.paste(Image.new("RGB", (SIZE, SIZE), (124, 108, 255)), (0, 0), glow)

draw = ImageDraw.Draw(img)
draw.text((SIZE / 2 + 8, SIZE / 2 - 6), "G", font=font, anchor="mm", fill=(244, 243, 250))
# The accent: the dot inside the G's counter, the echo coming back.
draw.ellipse([770, 434, 852, 516], fill=(255, 106, 213))

img.save("brand/icon-mono.png")
print("brand/icon-mono.png written", img.size)
