#!/usr/bin/env python3
"""Add the audit-fix locale keys to the three locale files, idempotently."""
import json

INSERTS = {
    "en": {
        "detail": {"viewScreenshot": "View screenshot", "continueWatching": "Continue watching"},
        "library": {"title": "Library"},
        "nav": {"primary": "Main menu"},
    },
    "ru": {
        "detail": {"viewScreenshot": "Открыть скриншот", "continueWatching": "Продолжить просмотр"},
        "library": {"title": "Библиотека"},
        "nav": {"primary": "Главное меню"},
    },
    "uk": {
        "detail": {"viewScreenshot": "Переглянути знімок", "continueWatching": "Продовжити перегляд"},
        "library": {"title": "Бібліотека"},
        "nav": {"primary": "Головне меню"},
    },
}

for tag, groups in INSERTS.items():
    path = f"src/renderer/src/locales/{tag}.json"
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    for section, keys in groups.items():
        doc.setdefault(section, {}).update(keys)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"{tag}: {sum(len(v) for v in groups.values())} keys written")
