#!/usr/bin/env python3
"""Seed a deterministic 50-page downloaded chapter + DB row so the reader can be
opened with zero network (see pagesOf in core/api/manga.ts: a downloaded_chapters
row + files under userData/downloads/<manga>/<chapter>/ makes the reader serve
them through hibiki-download://).

Usage: seed_chapter.py <userData-dir>
"""
import json
import os
import sqlite3
import sys
import zlib, struct, argparse

def png(path, w, h, seed):
    """Minimal deterministic PNG: RGB noise, no interlacing - decodes to w*h*3 bytes."""
    raw = bytearray()
    x = seed
    for _ in range(h):
        raw.append(0)  # filter none
        for _ in range(w * 3):
            x = (1103515245 * x + 12345) & 0xFFFFFFFF
            raw.append((x >> 16) & 0xFF)
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    body = zlib.compress(bytes(raw), 6)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", body) + chunk(b"IEND", b"")
    open(path, "wb").write(data)

def main():
    user = sys.argv[1]
    # 200 pages: the reader stress size (the window-loading path is what it exercises; 50 was
    # the RAM-measurement size).
    PAGES = int(sys.argv[2]) if len(sys.argv) > 2 else 50
    # pagesOf resolves the folder through toDownloadedChapter, whose mangaTitle comes from the
    # cachedAnime titles map - without an entry there it falls back to mangaId. Seed under "m1"
    # (the id the reader will ask for), so the on-disk path matches what the code computes.
    manga = "m1"
    chapter = "Chapter 1"
    chapter_dir = os.path.join(user, "downloads", manga, chapter)
    os.makedirs(chapter_dir, exist_ok=True)
    W, H = 1600, 2400   # a real webtoon page; decoded bitmap ~11.5 MB
    for i in range(1, PAGES + 1):
        png(os.path.join(chapter_dir, f"{i:04d}.png"), W, H, i * 7919)
    db = os.path.join(user, "hibiki.db")
    con = sqlite3.connect(db)
    cols = [r[1] for r in con.execute("PRAGMA table_info(downloaded_chapters)")]
    assert "source_id" in cols, f"table missing? {cols}"
    con.execute("""INSERT OR REPLACE INTO downloaded_chapters
        (source_id, manga_id, chapter_id, chapter_number, chapter_title, page_count, file_size_bytes, downloaded_at)
        VALUES ('apkm:testsrc', 'm1', 'c1', '1', ?, ?, ?, ?)""", (chapter, PAGES, PAGES * os.path.getsize(os.path.join(chapter_dir, "0001.png")), 1))
    # cached_chapters so the chapters query has something (reader falls back to [] anyway)
    try:
        con.execute("""INSERT OR REPLACE INTO cached_chapters (source_id, manga_id, cached_at)
            SELECT 'apkm:testsrc', 'm1', 1""")
    except Exception:
        pass
    con.commit(); con.close()
    # A minimal installed JS source (extensions/*.manifest.json + *.js): enough for
    # sources.list() to be non-empty, which __root.tsx:312 reads as "not a first run"
    # and skips the welcome wizard with - no localStorage tampering needed.
    ext = os.path.join(user, "extensions")
    os.makedirs(ext, exist_ok=True)
    mf = {"id": "js:measure", "name": "Measure Source", "version": "1.0.0", "lang": "en", "capabilities": []}
    json.dump(mf, open(os.path.join(ext, "js-measure.manifest.json"), "w"))
    open(os.path.join(ext, "js-measure.js"), "w").write(
        "// measurement seed source\n"
        "export function search(request) { return { items: [] }; }\n"
        "export function getLatest(request) { return { items: [] }; }\n"
    )
    print("seeded:", chapter_dir, "db:", db, "source: js:measure")

main()
