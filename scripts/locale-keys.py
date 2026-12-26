#!/usr/bin/env python3
"""Add the InterestPicker/Pagination locale keys to the three locale files, idempotently."""
import json

INSERTS = {
    "en": {"pagination": "Pagination", "picked": "picked", "of": "of"},
    "ru": {"pagination": "Страницы", "picked": "выбрано", "of": "из"},
    "uk": {"pagination": "Сторінки", "picked": "вибрано", "of": "з"},
}

for tag in INSERTS:
    path = f"src/renderer/src/locales/{tag}.json"
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    doc.setdefault("common", {})["pagination"] = INSERTS[tag]["pagination"]
    filters = doc.setdefault("search", {}).setdefault("filters", {})
    filters["picked"] = INSERTS[tag]["picked"]
    filters["of"] = INSERTS[tag]["of"]
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"{tag}: pagination/common + picked/of/search.filters written")
