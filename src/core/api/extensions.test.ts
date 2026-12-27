import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Platform } from "../../platform/types";
import type { ExtensionRuntime } from "../extensions/runtime";
import type { MarketplaceExtension } from "@shared/types";
import { installPlatform } from "../platform";
import { createExtensionsApi, repairMissingResolverDependencies } from "./extensions";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

vi.mock("../marketplace", () => ({
  fetchRepositoryIndex: vi.fn(),
  fetchExtensionFiles: vi.fn(),
  DEFAULT_REPOSITORY_URL: "https://x/index.json",
}));

const { fetchRepositoryIndex: fetchIndex, fetchExtensionFiles: fetchFiles } = vi.mocked(await import("../marketplace"));

const emit = vi.fn();
const apkUninstall = vi.fn();
const apkInstall = vi.fn();

function platform(): void {
  installPlatform({
    db: { get: () => null },
    paths: { userData: "data" },
    files: { join: (...parts: string[]) => parts.join("/"), exists: async () => true, writeText: async () => undefined },
    http: { request: async () => ({ status: 200, headers: {}, body: "" }) },
    events: { emit, on: () => () => undefined },
    apkSources: { install: apkInstall, uninstall: apkUninstall },
  } as unknown as Platform);
}

/** A runtime whose installed state the test scripts, with installs recorded. */
type RuntimeFake = ExtensionRuntime & { installs: string[]; resolverInstalls: string[]; reloads: number };
function runtime(state: {
  sources?: { id: string }[];
  versions?: Record<string, string>;
  resolvers?: Record<string, string>;
  requirements?: { originUrl: string; resolverIds: string[] }[];
}): RuntimeFake {
  const installs: string[] = [];
  const resolverInstalls: string[] = [];
  let reloads = 0;
  return {
    installs,
    resolverInstalls,
    get reloads() { return reloads; },
    list: () => state.sources ?? [{ id: "anichi" }],
    installedVersions: () => new Map(Object.entries(state.versions ?? {})),
    installedResolverVersions: () => ({ ...(state.resolvers ?? {}) }),
    installedResolverRequirements: () => (state.requirements ?? []).map((r) => ({ ...r })),
    install: async (id: string) => { installs.push(id); },
    installResolver: async (id: string) => { resolverInstalls.push(id); },
    uninstall: vi.fn(),
    reload: async () => { reloads++; },
    apkPackageOf: (id: string) => (id.startsWith("apk:") ? "pkg.of." + id : null),
  } as unknown as RuntimeFake;
}

const extension = (over: Partial<MarketplaceExtension> = {}): MarketplaceExtension => ({
  id: "anichi",
  name: "Anichi",
  version: "1.0.18",
  lang: "en",
  capabilities: ["PLAYBACK"],
  resolverDependencies: [],
  isNsfw: false,
  type: "source",
  manifestUrl: "https://x/anichi.manifest.json",
  ...over,
});

const resolver = (id: string): MarketplaceExtension => extension({ id, type: "player-resolver" });

beforeEach(() => {
  vi.clearAllMocks();
  platform();
});

describe("startup repair of missing resolver dependencies", () => {
  it("installs only the missing resolvers, skipping retired ids and ones the repository lacks", async () => {
    const rt = runtime({
      resolvers: { kodik: "1.0" },
      requirements: [{ originUrl: "https://x/index.json", resolverIds: ["kodik", "sibnet", "cvh", "gone", "dailymotion"] }],
    });
    fetchIndex.mockResolvedValue([resolver("dailymotion"), resolver("gone-mismatch"), extension()]);
    fetchFiles.mockResolvedValue({ manifestJson: "{}", jsPayload: "" });

    await expect(repairMissingResolverDependencies(rt)).resolves.toBe(true);
    // kodik is installed, sibnet/cvh are retired, gone is not in the index: only dailymotion.
    expect(rt.resolverInstalls).toEqual(["dailymotion"]);
    expect(fetchFiles).toHaveBeenCalledTimes(1);
  });

  it("reports nothing to do when every requirement is satisfied", async () => {
    const rt = runtime({
      resolvers: { kodik: "1.0" },
      requirements: [{ originUrl: "https://x/index.json", resolverIds: ["kodik"] }],
    });
    await expect(repairMissingResolverDependencies(rt)).resolves.toBe(false);
    expect(fetchIndex).not.toHaveBeenCalled();
  });

  it("survives a repository it cannot reach and still repairs the others", async () => {
    const rt = runtime({
      requirements: [
        { originUrl: "https://x/down.json", resolverIds: ["kodik"] },
        { originUrl: "https://x/up.json", resolverIds: ["dailymotion"] },
      ],
    });
    fetchIndex.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([resolver("dailymotion")]);
    fetchFiles.mockResolvedValue({ manifestJson: "{}", jsPayload: "" });

    await expect(repairMissingResolverDependencies(rt)).resolves.toBe(true);
    expect(rt.resolverInstalls).toEqual(["dailymotion"]);
  });

  it("keeps going when one resolver fails to install", async () => {
    const rt = runtime({ requirements: [{ originUrl: "https://x/index.json", resolverIds: ["kodik", "dailymotion"] }] });
    fetchIndex.mockResolvedValue([resolver("kodik"), resolver("dailymotion")]);
    let calls = 0;
    fetchFiles.mockImplementation(async (e: MarketplaceExtension) => {
      calls++;
      if (e.id === "kodik") throw new Error("corrupt manifest");
      return { manifestJson: "{}", jsPayload: "" };
    });

    await expect(repairMissingResolverDependencies(rt)).resolves.toBe(true);
    expect(rt.resolverInstalls).toEqual(["dailymotion"]);
    expect(calls).toBe(2);
  });
});

describe("the install / update / remove API", () => {
  it("installs a JS source, tells the renderer, and returns the runtime's list", async () => {
    const rt = runtime({ sources: [{ id: "anichi" }, { id: "animego" }] });
    fetchFiles.mockResolvedValue({ manifestJson: "{}", jsPayload: "" });
    const api = createExtensionsApi(rt);

    const sources = await api.install(extension(), "https://x/index.json");
    expect(rt.installs).toEqual(["anichi"]);
    expect(emit).toHaveBeenCalledWith("sources:changed");
    expect(sources.map((s) => s.id).sort()).toEqual(["anichi", "animego"]);
  });

  it("silently tolerates a resolver dependency that cannot be fetched", async () => {
    const rt = runtime({ requirements: [] });
    fetchFiles.mockImplementation(async (e: MarketplaceExtension) =>
      e.type === "player-resolver" ? Promise.reject(new Error("gone")) : Promise.resolve({ manifestJson: "{}", jsPayload: "" }));
    fetchIndex.mockResolvedValue([resolver("kodik")]);
    const api = createExtensionsApi(rt);

    const sources = await api.install(extension({ resolverDependencies: ["kodik"] }), "https://x/index.json");
    expect(rt.installs).toEqual(["anichi"]);
    expect(rt.resolverInstalls).toEqual([]);
    expect(sources).toHaveLength(1);
  });

  it("installs the resolvers a source declares as dependencies", async () => {
    const rt = runtime({});
    fetchFiles.mockResolvedValue({ manifestJson: "{}", jsPayload: "" });
    fetchIndex.mockResolvedValue([resolver("kodik")]);
    const api = createExtensionsApi(rt);

    await api.install(extension({ resolverDependencies: ["kodik"] }), "https://x/index.json");
    expect(rt.resolverInstalls).toEqual(["kodik"]);
  });

  it("refuses APK sources on a build without the APK host", async () => {
    installPlatform({
      db: { get: () => null }, paths: { userData: "data" },
      files: { join: (...parts: string[]) => parts.join("/"), exists: async () => true, writeText: async () => undefined },
      events: { emit: vi.fn(), on: () => () => undefined },
    } as unknown as Platform);
    const rt = runtime({});
    const api = createExtensionsApi(rt);
    await expect(
      api.install(extension({ apkPackage: "tachiyomi.all.mangadex", manifestUrl: "https://x/mangadex.apk" }), "https://x/index.json"),
    ).rejects.toThrow("APK sources are not available");
  });

  it("removes an APK source together with its package", async () => {
    const rt = runtime({ sources: [{ id: "apk:42" }] });
    const api = createExtensionsApi(rt);
    const sources = await api.uninstall("apk:42");
    expect(apkUninstall).toHaveBeenCalledWith("pkg.of.apk:42");
    expect(rt.reloads).toBe(1);
    expect(emit).toHaveBeenCalledWith("sources:changed");
    expect(sources).toEqual([{ id: "apk:42" }]);
  });

  it("removes a JS source by id", async () => {
    const rt = runtime({ sources: [] });
    const api = createExtensionsApi(rt);
    await api.uninstall("anichi");
    expect(rt.uninstall).toHaveBeenCalledWith("anichi");
    expect(emit).toHaveBeenCalledWith("sources:changed");
  });

  it("snapshots installed versions from one tick of runtime state", async () => {
    const rt = runtime({ versions: { anichi: "1.0.18" }, resolvers: { kodik: "3.2.0" } });
    const api = createExtensionsApi(rt);
    await expect(api.installedVersions()).resolves.toEqual({
      sources: { anichi: "1.0.18" },
      resolvers: { kodik: "3.2.0" },
    });
  });
});
