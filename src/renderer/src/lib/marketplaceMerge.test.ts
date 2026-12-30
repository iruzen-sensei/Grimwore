// The one shared merge + installed-seam for the Sources screen and the sidebar's update badge.
import { describe, expect, it } from "vitest";
import type { MarketplaceExtension, RepositoryFetchResult } from "@shared/types";
import { isMarketplaceExtensionInstalled, marketplaceVersionIndex, mergeMarketplaceExtensions } from "./marketplaceMerge";

function extension(overrides: Partial<MarketplaceExtension> & Pick<MarketplaceExtension, "id">): MarketplaceExtension {
  return {
    name: "MangaDex",
    version: "1.10",
    website: undefined,
    iconUrl: undefined,
    lang: "all",
    capabilities: ["MANGA"],
    resolverDependencies: [],
    isNsfw: false,
    type: "source",
    manifestUrl: "https://repo.test/apk/mangadex.apk",
    apkPackage: undefined,
    ...overrides,
  };
}

const ok = (url: string, extensions: MarketplaceExtension[]): RepositoryFetchResult => ({ url, ok: true, extensions });
const failed = (url: string): RepositoryFetchResult => ({ url, ok: false, error: "unavailable" });

describe("mergeMarketplaceExtensions", () => {
  it("keeps the first repository's card for an id, and for an Android package across language ids", () => {
    const merged = mergeMarketplaceExtensions(
      ["https://a.test", "https://b.test"],
      new Map<string, RepositoryFetchResult>([
        ["https://a.test", ok("https://a.test", [
          extension({ id: "apk:1000", apkPackage: "eu.kanade.tachiyomi.extension.all.mangadex", lang: "all" }),
        ])],
        ["https://b.test", ok("https://b.test", [
          // The same package under another language's id: the same extension, not a second card.
          extension({ id: "apk:1001", apkPackage: "eu.kanade.tachiyomi.extension.all.mangadex", lang: "en", name: "MangaDex" }),
          // An id the first repository already used belongs to its card, whatever lists it again.
          extension({ id: "apk:1000", apkPackage: "eu.kanade.tachiyomi.extension.en.mangakakalot", name: "Mangakakalot" }),
          // A different package under a fresh id: its own card.
          extension({ id: "apk:3000", apkPackage: "eu.kanade.tachiyomi.extension.en.weebcentral", name: "Weebcentral" }),
        ])],
      ]),
    );
    expect(merged.map((entry) => entry.id)).toEqual(["apk:1000", "apk:3000"]);
    expect(merged.find((entry) => entry.apkPackage?.includes("mangadex"))?.lang).toBe("all");
  });

  it("skips repositories that did not answer", () => {
    const merged = mergeMarketplaceExtensions(
      ["https://down.test", "https://up.test"],
      new Map<string, RepositoryFetchResult>([
        ["https://down.test", failed("https://down.test")],
        ["https://up.test", ok("https://up.test", [extension({ id: "apk:7" })])],
      ]),
    );
    expect(merged.map((entry) => entry.id)).toEqual(["apk:7"]);
  });
});

describe("isMarketplaceExtensionInstalled", () => {
  const installedVersions = new Map([["animego", "1.0.0"]]);
  // InstalledVersions.packages: package name -> one of its installed source ids. The KEYS are
  // what a marketplace card can be matched by - its values carry the installed source's own
  // "apkm:" id, which no card's "apk:<id>" ever meets.
  const installedPackages = new Set(["eu.kanade.tachiyomi.extension.all.mangadex"]);

  it("matches by the card's own id", () => {
    expect(isMarketplaceExtensionInstalled(extension({ id: "animego" }), installedVersions, installedPackages)).toBe(true);
    expect(isMarketplaceExtensionInstalled(extension({ id: "other" }), installedVersions, installedPackages)).toBe(false);
  });

  it("matches an installed APK extension by its package, not by ids that can never meet", () => {
    // The card says "apk:1000"; the installed source's own id is "apkm:1000" - comparing ids
    // read every installed APK extension as not-installed (invisible in the Extensions tab).
    const card = extension({ id: "apk:1000", apkPackage: "eu.kanade.tachiyomi.extension.all.mangadex" });
    expect(isMarketplaceExtensionInstalled(card, installedVersions, installedPackages)).toBe(true);
    const otherPackage = extension({ id: "apk:2000", apkPackage: "eu.kanade.tachiyomi.extension.en.mangakakalot" });
    expect(isMarketplaceExtensionInstalled(otherPackage, installedVersions, installedPackages)).toBe(false);
  });
});

describe("marketplaceVersionIndex", () => {
  it("answers a card's apk: id with the installed source's apkm: version", () => {
    const index = marketplaceVersionIndex({
      sources: { "apkm:1000": "1.6.7", animego: "1.0.0" },
      packages: { "eu.kanade.tachiyomi.extension.all.mangadex": "apkm:1000" },
      resolvers: {},
    });
    expect(index.get("apk:1000")).toBe("1.6.7");
    expect(index.get("apkm:1000")).toBe("1.6.7");
    expect(index.get("animego")).toBe("1.0.0");
  });
});
