// Repository index parsing: the Aniyomi/Mihon array form, and the Komikku object form
// (extensionList.extensions) the cursed-manga repository uses. Against the in-memory platform
// the HTTP layer is a canned index, so a test is proof the right fields were read from it.
import { describe, expect, it, vi } from "vitest";
import { fetchRepositoryIndex, isAnimeApkPackage, repositoryIndexCandidates, repositoryKey, resolveRepositoryUrl } from "../marketplace";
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

/** A platform whose HTTP answers per URL: 200 with the Komikku index for the URLs in `live`,
 * 404 for anything else - the shape of keiyoushi's repository (index.json, no index.min.json).
 * The cache-buster and the refs/heads/main rewrite the marketplace applies are both undone
 * before matching, so `live` holds the plain spellings. */
function withRepository(live: string[]) {
  const body = JSON.stringify({ extensionList: { extensions: [
    { name: "AchyManga", packageName: "eu.kanade.tachiyomi.extension.all.achymanga", versionName: "1.6.1", resources: { apkUrl: "https://repo.test/apk/achy.apk" }, sources: [{ id: "77", name: "AchyManga", language: "en" }] },
  ] } });
  installPlatform({
    apkSources: {},
    http: { request: async ({ url }: { url: string }) => {
      const bare = url.split("?")[0].replace("/refs/heads/main/", "/main/");
      return live.includes(bare) ? { status: 200, url: bare, headers: {}, body } : { status: 404, url: bare, headers: {}, body: "" };
    } },
  } as unknown as Platform);
}

describe("repository URL resolution", () => {
  it("falls back to the .json beside a raw .min.json that 404s (keiyoushi publishes no index.min.json)", async () => {
    withRepository(["https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json"]);
    // The spelling every guide hands out; keiyoushi 404s it.
    const resolved = await resolveRepositoryUrl("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json");
    expect(resolved).toBe("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json");
  });

  it("maps the .pb address keiyoushi's README hands out to the JSON index beside it", async () => {
    withRepository(["https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json"]);
    const resolved = await resolveRepositoryUrl("https://github.com/keiyoushi/extensions/raw/repo/index.pb");
    expect(resolved).toBe("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json");
  });

  it("lists the sibling spellings for a raw index URL and none for an unrelated host", () => {
    expect(repositoryIndexCandidates("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json")).toEqual([
      "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json",
      "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json",
    ]);
    expect(repositoryIndexCandidates("https://github.com/keiyoushi/extensions/raw/repo/index.pb")).toEqual([
      "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json",
      "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json",
    ]);
    expect(repositoryIndexCandidates("https://example.com/index.json")).toEqual(["https://example.com/index.json"]);
  });

  it("treats the .pb, .min.json and .json spellings of one index as the same repository", () => {
    const key = repositoryKey("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json");
    expect(repositoryKey("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json")).toBe(key);
    expect(repositoryKey("https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.pb")).toBe(key);
    // The preinstalled yuzono anime repository is a different one, whatever spelling.
    expect(repositoryKey("https://raw.githubusercontent.com/yuzono/anime-repo/repo/index.json")).not.toBe(key);
  });

  it("resolves a GitHub repository page across the usual branches and index locations", async () => {
    withRepository(["https://raw.githubusercontent.com/keiyoushi/extensions/main/index.json"]);
    const resolved = await resolveRepositoryUrl("https://github.com/keiyoushi/extensions");
    expect(resolved).toBe("https://raw.githubusercontent.com/keiyoushi/extensions/main/index.json");
  });
});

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

  it("gives one card to a source listed under many language ids (MangaDex's fifty)", async () => {
    // The real MangaDex package lists the same source name under ~50 language ids; before the
    // name-scoped rule that produced fifty identical "MangaDex" cards - the same information
    // shown fifty times over. One card, standing for the "all" variant.
    const langs = ["all", "en", "ru", "uk", "ja", "de"];
    withIndex(JSON.stringify([
      { name: "MangaDex", pkg: "eu.kanade.tachiyomi.extension.all.mangadex", apk: "mangadex.apk", version: "1.10",
        sources: langs.map((lang, i) => ({ id: String(1000 + i), name: "MangaDex", lang })) },
    ]));
    const entries = await fetchRepositoryIndex("https://repo.test/index.min.json");
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe("apk:1000"); // the "all" variant's id
    expect(entries[0].lang).toBe("all");
    expect(entries[0].name).toBe("MangaDex");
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
