// The one place that decides which source a browsing surface may settle on (lib/sourceKind.ts),
// tested as the rule itself: never cross kinds, whatever the active ids, install order or
// capability spellings happen to be. Every callsite (home, catalog, search, spotlight, the
// manga section's pages) runs through these helpers, so this file is the isolation guarantee
// for all of them at once.
import { describe, expect, it } from "vitest";
import type { SourceInfo } from "@shared/types";
import { isMangaSourceId, pickBrowsingSource, pickSourceOfKind, sourceKindOf, sourcesOfKind, type SourceKind } from "./sourceKind";

// The shape pickSourceOfKind reads; only id+capabilities matter, so a minimal object is honest.
function src(id: string, capabilities: string[] = [], name = id): SourceInfo {
  return { id, name, capabilities: capabilities as SourceInfo["capabilities"] } as SourceInfo;
}

const ANIME_A = src("apk:anione", [], "Anione");
const ANIME_B = src("apk:anitwo", [], "Anitwo");
const MANGA_PREFIX = src("apkm:mihon", [], "Mihon");
const MANGA_CAP = src("apk:somejs", ["MANGA"], "SomeJS");
const MANGA_CAP_ONLY = src("js:mangasrc", ["MANGA"], "JSManga");

describe("isMangaSourceId / sourceKindOf", () => {
  it("recognizes the apkm: prefix as manga", () => {
    expect(isMangaSourceId("apkm:anything")).toBe(true);
    expect(isMangaSourceId("apk:anione")).toBe(false);
    expect(sourceKindOf(MANGA_PREFIX)).toBe<SourceKind>("manga");
    expect(sourceKindOf(ANIME_A)).toBe<SourceKind>("anime");
  });

  it("a MANGA capability marks manga whatever the id", () => {
    expect(sourceKindOf(MANGA_CAP)).toBe<SourceKind>("manga");
    expect(sourceKindOf(MANGA_CAP_ONLY)).toBe<SourceKind>("manga");
    // ...and a source with neither the prefix nor the capability is anime.
    expect(sourceKindOf(src("apk:plain", [], "Plain"))).toBe<SourceKind>("anime");
  });
});

describe("sourcesOfKind", () => {
  it("splits a mixed list without dropping or doubling anyone", () => {
    const all = [ANIME_A, MANGA_PREFIX, ANIME_B, MANGA_CAP, MANGA_CAP_ONLY];
    expect(sourcesOfKind(all, "anime").map((s) => s.id)).toEqual(["apk:anione", "apk:anitwo"]);
    expect(sourcesOfKind(all, "manga").map((s) => s.id)).toEqual(["apkm:mihon", "apk:somejs", "js:mangasrc"]);
    expect(sourcesOfKind(all, "anime").length + sourcesOfKind(all, "manga").length).toBe(all.length);
  });

  it("undefined and empty lists answer empty, never throw", () => {
    expect(sourcesOfKind(undefined, "anime")).toEqual([]);
    expect(sourcesOfKind([], "manga")).toEqual([]);
  });
});

describe("pickSourceOfKind - the isolation guarantee", () => {
  it("an anime surface never settles on a manga source, even with none of its own installed", () => {
    // The original bug: only a manga source installed, the anime home fell back to [0] and
    // answered with its listings. The pick must be undefined instead, so the page shows its
    // own empty state.
    expect(pickSourceOfKind([MANGA_PREFIX], "anime", null)).toBeUndefined();
    expect(pickSourceOfKind([MANGA_PREFIX, MANGA_CAP], "anime", "apkm:mihon")).toBeUndefined();
  });

  it("a manga surface never settles on an anime source", () => {
    expect(pickSourceOfKind([ANIME_A], "manga", null)).toBeUndefined();
    expect(pickSourceOfKind([ANIME_A, ANIME_B], "manga", "apk:anione")).toBeUndefined();
  });

  it("the active pick wins when it is of the surface's own kind and still installed", () => {
    expect(pickSourceOfKind([ANIME_A, ANIME_B, MANGA_PREFIX], "anime", ANIME_B.id)?.id).toBe("apk:anitwo");
    expect(pickSourceOfKind([ANIME_A, MANGA_PREFIX, MANGA_CAP], "manga", MANGA_CAP.id)?.id).toBe("apk:somejs");
  });

  it("a stale or foreign active id falls back to the first of its own kind, not to [0]-of-anything", () => {
    // Uninstalled pick:
    expect(pickSourceOfKind([MANGA_PREFIX, ANIME_A], "anime", "apk:gone")?.id).toBe("apk:anione");
    // A pick that belongs to the other kind must not be honored even if the surface has none:
    expect(pickSourceOfKind([ANIME_A, MANGA_PREFIX], "anime", MANGA_PREFIX.id)?.id).toBe("apk:anione");
    expect(pickSourceOfKind([ANIME_A, MANGA_PREFIX], "manga", ANIME_A.id)?.id).toBe("apkm:mihon");
  });

  it("order-independence: whichever kind is installed first never captures the other's surface", () => {
    // The first-install path (sources.tsx) routes by kind; this pins the picking half.
    expect(pickSourceOfKind([MANGA_PREFIX, ANIME_A], "anime", null)?.id).toBe("apk:anione");
    expect(pickSourceOfKind([ANIME_A, MANGA_PREFIX], "manga", null)?.id).toBe("apkm:mihon");
  });
});

describe("pickBrowsingSource - the catalog's one surface", () => {
  it("the anime slot's pick wins, whatever its kind - there is no mode to switch anymore", () => {
    // The unified catalog writes whichever source was picked into the anime slot, manga included:
    // a manga source selected on the sources page is what the catalog must browse next.
    expect(pickBrowsingSource([ANIME_A, MANGA_PREFIX], MANGA_PREFIX.id, MANGA_PREFIX.id)?.id).toBe("apkm:mihon");
    expect(pickBrowsingSource([MANGA_PREFIX, ANIME_A], MANGA_PREFIX.id, null)?.id).toBe("apkm:mihon");
  });

  it("the manga slot answers when only it names an installed source", () => {
    // A pre-unification install points the manga slot at its manga source and the anime slot at
    // nothing: the catalog must still browse the manga pick rather than waiting for a re-pick.
    expect(pickBrowsingSource([ANIME_A, MANGA_PREFIX], null, MANGA_PREFIX.id)?.id).toBe("apkm:mihon");
    // A stale anime slot (uninstalled) defers to the manga slot the same way.
    expect(pickBrowsingSource([MANGA_PREFIX], "apk:gone", MANGA_PREFIX.id)?.id).toBe("apkm:mihon");
  });

  it("with no picks at all, the first anime source keeps the catalog's old fallback", () => {
    expect(pickBrowsingSource([MANGA_PREFIX, ANIME_A, ANIME_B], null, null)?.id).toBe("apk:anione");
  });

  it("a manga-only install browses its manga source - the catalog serves both kinds", () => {
    expect(pickBrowsingSource([MANGA_PREFIX, MANGA_CAP], null, null)?.id).toBe("apkm:mihon");
    expect(pickBrowsingSource([MANGA_CAP_ONLY], null, null)?.id).toBe("js:mangasrc");
  });

  it("an empty or missing list answers undefined so the page shows its own empty state", () => {
    expect(pickBrowsingSource(undefined, null, null)).toBeUndefined();
    expect(pickBrowsingSource([], "apk:anione", "apkm:mihon")).toBeUndefined();
  });
});
