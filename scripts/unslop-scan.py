#!/usr/bin/env python3
"""unslop's signs checklist, mechanically greppable half, over the app's source and locale
copy. Reports one line per sign with its locations; judgment stays with the reader - the
app's committed design system (liquid glass, tracked uppercase eyebrows, spring sliders)
is deliberate and is not counted as slop."""
import glob
import re
import unicodedata

TSX = glob.glob("src/renderer/src/**/*.tsx", recursive=True)
CSS = glob.glob("src/renderer/src/**/*.css", recursive=True)
LOCALES = ["src/renderer/src/locales/en.json", "src/renderer/src/locales/ru.json", "src/renderer/src/locales/uk.json"]

def scan(name, pattern, files=TSX, flags=0, max_show=6):
    hits = []
    for path in files:
        for i, line in enumerate(open(path, encoding="utf-8"), 1):
            if re.search(pattern, line, flags):
                hits.append(f"{path.split('src/renderer/src/')[-1]}:{i}")
    print(f"--- {name}: {len(hits)}" + ("" if hits else " (clean)"))
    for h in hits[:max_show]:
        print(f"    {h}")
    if len(hits) > max_show:
        print(f"    ... +{len(hits) - max_show} more")

print("== unslop signs scan ==")
scan("gradient text (bg-clip-text)", r"bg-clip-text|text-transparent\s+bg-gradient")
scan("hue gradient on surfaces/buttons/nav", r"bg-gradient-to-[rb] from-(?!text)|from-(?:rose|pink|violet|purple|indigo|blue|sky|cyan|teal|emerald|lime|amber|orange|red)-\d+ to-")
scan("colored glow shadows (shadow with rgb/hex)", r"shadow-\[0 [^]]*rgba\((?!0, 0, 0)|shadow-\[0 [^]]*#[0-9a-f]{6}")
scan("animate-pulse", r"animate-pulse")
scan("animate-ping", r"animate-ping")
scan("transition-all", r"transition-all\b")
scan("hover:scale on rows/cards", r"hover:scale-\[?1")
scan("font weight 800/900", r"font-(?:extrabold|black)|font-\[(?:800|900)\]")
scan("italic for emphasis", r"\bitalic\b")
scan("negative tracking on small text", r"text-(?:\[1[01]px\]|xs)[^\"']*tracking-\[-")
scan("hard offset shadows", r"shadow-\[\d+px \d+px 0\]")
scan("text below 11px", r"text-\[(?:[0-9](?:\.[0-9]+)?|10(?:\.[0-9]+)?)px\]")

# emoji as icons or label decoration in JSX text
EMOJI = re.compile("[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]")
emoji_hits = []
for path in TSX:
    for i, line in enumerate(open(path, encoding="utf-8"), 1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        for ch in stripped:
            if EMOJI.match(ch):
                emoji_hits.append(f"{path.split('src/renderer/src/')[-1]}:{i}: {stripped[:70]}")
                break
print(f"--- emoji in JSX: {len(emoji_hits)}" + ("" if emoji_hits else " (clean)"))
for h in emoji_hits[:6]:
    print(f"    {h}")

# locale copy: hype words, exclamation marks, greeting headlines
print("== locale copy ==")
for path in LOCALES:
    text = open(path, encoding="utf-8").read()
    hype = [w for w in ("seamless", "supercharge", "unlock ", "revolutionize", "game-changing", "magical") if w in text.lower()]
    bangs = re.findall(r'[^!?]{0,30}![^!]', text)
    print(f"--- {path.split('/')[-1]}: hype={hype or 'clean'} exclamation={'clean' if not bangs else bangs[:4]}")

# number format consistency across a screen is visual judgment; skipped here.
print("== done ==")
