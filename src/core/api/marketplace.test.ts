// Repository index parsing: the Aniyomi/Mihon array form, and the Komikku object form
// (extensionList.extensions) the cursed-manga repository uses. Against the in-memory platform
// the HTTP layer is a canned index, so a test is proof the right fields were read from it.
import { describe, expect, it, vi } from "vitest";
import { fetchRepositoryIndex, isAnimeApkPackage } from "../marketplace";
import { installPlatform } from "../platform";
import type { Platform } from "../../platform/types";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/** A platform whose HTTP answers every request with `body` (the index text). */
function withIndex(body: string) {
  installPlatform({
    apkSources: {},
    http: { request: async () => ({ status: 200, url: "https://repo.test/index.json", headers: {}, body }) },
  } as unknown as Platform);
}

describe("Aniyomi/Mihon array index", () => {
  it("marks manga packages as MANGA and anime packages as PLAYBACK", async () => {
    withIndex(JSON.stringify([
      { name: "Aniyomi: AnimeXin", pkg: "eu.kanade.tachiyomi.animeextension.all.animexin", apk: "animexin.apk", version: "1.2", sources: [{ id: "123", name: "AnimeXin", lang: "en" }] },
      { name: "MangaKakalot", pkg: "eu.kanade.tachiyomi.extension.all.mangakakalot", apk: "mangakakalot.apk", version: "1.3", sources: [{ id: "456", name: "MangaKakalot", lang: "en" }] },
    ]));
    const entries = await fetchRepositoryIndex("https://repo.test/index.min.json");
    expect(entries.map((entry) => [entry.id, entry.capabilities])).toEqual([
      ["apk:123", ["PLAYBACK"]],
      ["apk:456", ["MANGA"]],
    ]);
    // The APK URL resolves beside the index, icons likewise - the Mihon repository layout.
    expect(entries[0].manifestUrl).toBe("https://repo.test/apk/animexin.apk");
    expect(entries[0].iconUrl).toBe("https://repo.test/icon/eu.kanade.tachiyomi.animeextension.all.animexin.png");
  });
});

describe("Komikku index (extensionList)", () => {
  it("reads the cursed-manga shape: packageName, resources.apkUrl, contentWarning", async () => {
    withIndex(JSON.stringify({
      name: "Yūzōnō's cursed manga",
      extensionList: { extensions: [
        {
          name: "E-Hentai",
          packageName: "eu.kanade.tachiyomi.extension.all.ehentai",
          versionName: "1.6.2",
          contentWarning: "CONTENT_WARNING_NSFW",
          resources: {
            apkUrl: "https://github.com/yuzono/cursed-manga-repo/releases/download/21c6978/tachiyomi-all.ehentai-v1.6.2.apk",
            iconUrl: "https://cdn.jsdelivr.net/gh/yuzono/icon.png",
          },
          sources: [{ id: "8100626124886895451", name: "E-Hentai", language: "ja", homeUrl: "https://e-hentai.org" }],
        },
      ] },
    }));
    const entries = await fetchRepositoryIndex("https://repo.test/index.json");
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.id).toBe("apk:8100626124886895451");
    expect(entry.name).toBe("E-Hentai");
    expect(entry.capabilities).toEqual(["MANGA"]);
    expect(entry.isNsfw).toBe(true);
    expect(entry.manifestUrl).toContain("releases/download/21c6978/");
    expect(entry.version).toBe("1.6.2");
  });

  it("still lists a package whose sources are absent, as one card for the extension", async () => {
    withIndex(JSON.stringify({
      extensionList: { extensions: [
        { name: "Some Reader", packageName: "eu.kanade.tachiyomi.extension.all.somereader", resources: { apkUrl: "https://repo.test/apk/some.apk" } },
      ] },
    }));
    const entries = await fetchRepositoryIndex("https://repo.test/index.json");
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("Some Reader");
    expect(entries[0].capabilities).toEqual(["MANGA"]);
    // No listed source id: the package name stands in, so the card still has a stable identity.
    expect(entries[0].id).toBe("apk:eu.kanade.tachiyomi.extension.all.somereader");
  });
});

describe("isAnimeApkPackage", () => {
  it("recognizes Aniyomi's anime namespace and nothing else", () => {
    expect(isAnimeApkPackage("eu.kanade.tachiyomi.animeextension.all.animexin")).toBe(true);
    expect(isAnimeApkPackage("eu.kanade.tachiyomi.extension.all.mangakakalot")).toBe(false);
    expect(isAnimeApkPackage("eu.kanade.tachiyomi.extension.all.ehentai")).toBe(false);
  });
});
