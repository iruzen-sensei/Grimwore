// Talks to hibiki-sources-style repositories over plain HTTPS: a `repository/index.json` listing
// available extensions, and a `<id>.manifest.json` + `<id>.js` pair per extension (see
// hibiki-sources' own layout) — the exact same convention the Android app's
// ExtensionMarketplaceClient speaks, so both clients can share a repository. Unlike Android,
// which merges manifest+payload into one on-device JSON file, the desktop runtime already reads
// extensions as separate `<id>.manifest.json`/`<id>.js` files (see extensions/runtime.ts), so
// installing here just means fetching and writing those two files as-is — no merge step needed.
import type { MarketplaceExtension, RepositoryFetchResult } from "@shared/types";
import { getPlatform } from "./platform";

export const DEFAULT_REPOSITORY_URL =
  "https://raw.githubusercontent.com/akkirrai1337/hibiki-sources/main/repository/index.json";

const MANIFEST_SUFFIX = ".manifest.json";
const GITHUB_RAW_MAIN_URL = /^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+)\/main\/(.+)$/;

export function isHttpsRepositoryUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.host.length > 0;
  } catch {
    return false;
  }
}

// raw.githubusercontent.com sits behind a CDN that caches each URL for a few minutes and ignores
// no-cache request headers from anonymous clients — a per-request query param is the only
// reliable bypass, and the fully-qualified branch ref (.../refs/heads/main/...) reaches the fresh
// object more reliably than the short branch form. Mirrors the Android client's workaround.
function stableUrl(url: string): string {
  const withStableRef = url.replace(GITHUB_RAW_MAIN_URL, (_m, repo, rest) => `${repo}/refs/heads/main/${rest}`);
  const separator = withStableRef.includes("?") ? "&" : "?";
  return `${withStableRef}${separator}cachebust=${Date.now()}`;
}

async function getText(url: string, label: string): Promise<string> {
  if (!isHttpsRepositoryUrl(url)) throw new Error(`${label} URL must use HTTPS`);
  const response = await getPlatform().http.request({
    url: stableUrl(url),
    headers: { "Cache-Control": "no-cache, no-store", Pragma: "no-cache" },
  });
  if (response.status < 200 || response.status >= 300) throw new Error(`${label} request failed: HTTP ${response.status}`);
  return response.body;
}

/** The Aniyomi APK repository the Android build starts with, beside DEFAULT_REPOSITORY_URL. */
export const DEFAULT_APK_REPOSITORY_URL = "https://raw.githubusercontent.com/yuzono/anime-repo/repo/index.min.json";

/** Yūzōnō's manga repository (Mihon-format index), preinstalled in earlier builds. RETIRED: the
 * index it serves now holds only Mihon's deprecation notices ("Outdated App", "Update to Mihon
 * 0.20.1+"), whose APKs it no longer hosts - every card in it installed to a Download failed:
 * HTTP 404. No longer seeded; installations that still list it drop it once (see
 * api/repositories.ts). Kept for that retirement and for the tests that pin its spelling. */
export const DEFAULT_APK_MANGA_REPOSITORY_URL = "https://raw.githubusercontent.com/yuzono/manga-repo/repo/index.min.json";
/** Yūzōnō's cursed-manga repository (Komikku format): the manga extensions the reader can use,
 * preinstalled the same way the anime repository is. Its index lives beside APKs released on
 * GitHub Releases. */
export const DEFAULT_APK_CURSED_REPOSITORY_URL = "https://raw.githubusercontent.com/yuzono/cursed-manga-repo/repo/index.json";

/** Keiyoushi's extensions repository - the largest manga catalogue (1700+ Mihon extensions, Komikku
 * format). It is the one big repository that publishes no index.min.json: guides and Mihon's own
 * add-repo sheet hand out the .../repo/index.min.json spelling, which 404s here (see
 * rawIndexSiblings), and keiyoushi's README hands out an index.pb the app cannot read either. */
export const DEFAULT_APK_KEIYOUSHI_REPOSITORY_URL = "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json";

interface AniyomiIndexEntry {
  name: string;
  pkg: string;
  apk: string;
  lang?: string;
  version?: string;
  nsfw?: number;
  sources?: Array<{ name: string; lang?: string; id: string; baseUrl?: string }>;
}

/** A Komikku repository's index (yuzono's cursed-manga-repo uses this shape): everything about an
 * extension lives under extensionList, with APK and icon as full URLs rather than paths beside
 * the index. One index speaks either this or the Aniyomi/Mihon shape, never both. */
interface KomikkuIndex {
  extensionList?: { extensions?: KomikkuExtension[] } | KomikkuExtension[];
}

interface KomikkuExtension {
  name: string;
  packageName: string;
  versionName?: string;
  /** "CONTENT_WARNING_NSFW" is the only value seen in the wild. */
  contentWarning?: string;
  resources?: { apkUrl?: string; iconUrl?: string };
  sources?: Array<{ name: string; language?: string; id?: string; homeUrl?: string }>;
}

export async function fetchRepositoryIndex(url: string): Promise<MarketplaceExtension[]> {
  const text = await getText(url, "Repository index");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Repository index is invalid");
  }
  // An Aniyomi/Mihon-style repository: an array of APK entries (index.min.json beside apk/ and icon/).
  if (Array.isArray(parsed)) return apkIndexEntries(url, parsed as AniyomiIndexEntry[]);
  const asObject = parsed as { extensions?: MarketplaceExtension[] } & KomikkuIndex;
  // A Komikku-style repository: extensionList.extensions with full APK URLs.
  if (asObject.extensionList) return komikkuIndexEntries(asObject);
  return asObject.extensions ?? [];
}

/**
 * An APK repository's entries as marketplace entries - one per source (the ids are the ones the
 * installed source will have, "apk:<Aniyomi id>"), all pointing at their package's APK. Only a
 * platform that runs APK sources can use them.
 */
function apkIndexEntries(indexUrl: string, entries: AniyomiIndexEntry[]): MarketplaceExtension[] {
  if (!getPlatform().apkSources) throw new Error("APK repositories (Aniyomi extensions) are not available in this build");
  const resolve = (path: string) => new URL(path, indexUrl).toString();
  return entries.flatMap((entry) => {
    if (!entry.pkg || !entry.apk) return [];
    const extensionName = entry.name.replace(/^(Aniyomi|Tachiyomi): /, "");
    const sources = entry.sources?.length ? entry.sources : [];
    // One card per distinct source name, and never more than one per name even when the package
    // lists that name under several language variants (AnimeWorld India in nine languages - one
    // source to pick, not nine look-alike rows; the package installs them all anyway). MangaDex
    // is the loud case: one package, one source name, FIFTY language ids - without the package
    // scoped to the name, the same "MangaDex" card appeared once per id. The card stands for the
    // variant in no particular language, else English, else the first.
    const byName = new Map<string, typeof sources>();
    for (const source of sources) byName.set(source.name, [...(byName.get(source.name) ?? []), source]);
    const distinctNames = byName.size;
    return [...byName.values()].map((variants): MarketplaceExtension => {
      const source = variants.find((v) => v.lang === "all") ?? variants.find((v) => v.lang === "en") ?? variants[0];
      return {
        id: `apk:${source.id}`,
        name: distinctNames > 1 ? source.name : extensionName,
        version: entry.version ?? "0",
        website: source.baseUrl ?? null,
        iconUrl: resolve(`icon/${entry.pkg}.png`),
        lang: variants.length > 1 ? "all" : source.lang ?? entry.lang ?? "all",
        // What the package is: an Aniyomi extension plays video, a Mihon/Tachiyomi one reads
        // manga. The package name says which (".animeextension." is Aniyomi's namespace), and the
        // installed source's own info confirms it once installed - this is only the marketplace
        // card's promise of what will appear in which group.
        capabilities: isAnimeApkPackage(entry.pkg) ? ["PLAYBACK"] : ["MANGA"],
        resolverDependencies: [],
        isNsfw: entry.nsfw === 1,
        type: "source",
        manifestUrl: resolve(`apk/${entry.apk}`),
        apkPackage: entry.pkg,
      };
    });
  });
}

/** True for Aniyomi (anime) extension packages: their own namespace, "tachiyomi.animeextension". */
export function isAnimeApkPackage(pkg: string): boolean {
  return /\.animeextension\./.test(pkg);
}

/** A Komikku repository's entries in the marketplace's shape - same fields as the Aniyomi form,
 * different names (packageName, resources.apkUrl, contentWarning), plus full URLs already. */
function komikkuIndexEntries(index: KomikkuIndex): MarketplaceExtension[] {
  if (!getPlatform().apkSources) throw new Error("APK repositories (Aniyomi extensions) are not available in this build");
  const listed = Array.isArray(index.extensionList) ? index.extensionList : index.extensionList?.extensions ?? [];
  return listed.flatMap((entry) => {
    const apk = entry.resources?.apkUrl;
    if (!entry.packageName || !apk) return [];
    const sources = entry.sources ?? [];
    const byName = new Map<string, typeof sources>();
    for (const source of sources) byName.set(source.name, [...(byName.get(source.name) ?? []), source]);
    const variants = [...byName.values()];
    // A package with no listed sources still installs - one card for the extension itself.
    if (variants.length === 0) variants.push([]);
    const distinctNames = byName.size;
    return variants.map((listedSources): MarketplaceExtension => {
      const source = listedSources.find((v) => v.language === "all") ?? listedSources.find((v) => v.language === "en") ?? listedSources[0];
      return {
        id: `apk:${source?.id ?? entry.packageName}`,
        name: distinctNames > 1 && source ? source.name : entry.name,
        version: entry.versionName ?? "0",
        website: source?.homeUrl ?? null,
        iconUrl: entry.resources?.iconUrl ?? null,
        lang: listedSources.length > 1 ? "all" : source?.language ?? "all",
        capabilities: isAnimeApkPackage(entry.packageName) ? ["PLAYBACK"] : ["MANGA"],
        resolverDependencies: [],
        isNsfw: entry.contentWarning === "CONTENT_WARNING_NSFW",
        type: "source",
        manifestUrl: apk,
        apkPackage: entry.packageName,
      };
    });
  });
}

// Where an index usually sits in a GitHub repository: hibiki-sources' own layout, then an
// Aniyomi/Mihon repository's (index.min.json, often on a "repo" branch), then a bare index.json.
const INDEX_PATHS = ["repository/index.json", "index.min.json", "index.json"];
const DEFAULT_BRANCHES = ["main", "master", "repo"];

/** The spellings of an index that live beside the one asked for: the .min.json twin, the bare
 * .json, and the protobuf .pb Mihon's own add-repo sheet (and keiyoushi's README) hand out - the
 * app reads only JSON, but the .pb address still identifies the repository, so it maps to the
 * JSON indexes beside it. This is what makes a direct raw URL survive a repository that
 * publishes one spelling and not another: keiyoushi, the one big repo with no index.min.json. */
function rawIndexSiblings(url: URL): string[] {
  const name = url.pathname.split("/").pop() ?? "";
  if (name === "index.min.json") return [url.toString(), url.toString().replace(/index\.min\.json$/, "index.json")];
  if (name === "index.pb") return [url.toString().replace(/index\.pb$/, "index.json"), url.toString().replace(/index\.pb$/, "index.min.json")];
  return [url.toString()];
}

/**
 * The raw index URLs a typed repository address may stand for, most likely first. A direct index
 * URL is itself (plus its sibling spellings, for repositories that publish one and not another);
 * a GitHub file page (github.com/o/r/blob/<ref>/path) is that file's raw copy; a GitHub
 * repository page (github.com/o/r, or a branch or folder of it) is each usual index location on
 * that branch, or on the usual branches. The scheme may be left out.
 */
export function repositoryIndexCandidates(input: string): string[] {
  const text = /^[a-z][a-z\d+.-]*:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return [text];
  }
  // A raw index address: itself plus its sibling spellings (a .min.json that 404s tries the bare
  // .json beside it; a .pb Mihon hands out maps to the JSON indexes it sits beside).
  if (url.hostname === "raw.githubusercontent.com") return rawIndexSiblings(url);
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return [url.toString()];
  const [owner, repository, kind, ref, ...rest] = url.pathname.split("/").filter(Boolean);
  if (!owner || !repository) return [url.toString()];
  const repo = repository.replace(/\.git$/, "");
  const raw = (branch: string, path: string) => `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
  // A file on github.com - its blob page, or the raw download path keiyoushi's README hands out
  // (github.com/o/r/raw/<ref>/<path>) - is that file's raw copy, plus the sibling spellings.
  if ((kind === "blob" || kind === "raw") && ref && rest.length > 0) return rawIndexSiblings(new URL(raw(ref, rest.join("/"))));
  const branches = kind === "tree" && ref ? [ref] : DEFAULT_BRANCHES;
  const folder = kind === "tree" && rest.length > 0 ? `${rest.join("/")}/` : "";
  return branches.flatMap((branch) => INDEX_PATHS.map((path) => raw(branch, folder + path)));
}

/**
 * What makes two repository URLs the same repository: case-insensitive host, no query or fragment,
 * no trailing slash, and on raw.githubusercontent.com a case-insensitive owner and repository with
 * the long branch form (refs/heads/<branch>) read as the short one - so ".../refs/heads/main/..."
 * typed by hand is the preinstalled ".../main/..." and not a second copy of it.
 */
export function repositoryKey(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return url.trim();
  }
  const host = parsed.hostname.toLowerCase();
  let segments = parsed.pathname.split("/").filter(Boolean);
  if (host === "raw.githubusercontent.com" && segments.length >= 2) {
    const [owner, repo, ...rest] = segments;
    const path = rest[0] === "refs" && rest[1] === "heads" ? rest.slice(2) : rest;
    // The index's own spelling is part of the repository's identity for no purpose: the .pb,
    // .min.json and plain .json forms of the one index are the same repository, whichever a
    // guide handed out, so they fold to one spelling here (and only here - the saved URL keeps
    // the spelling that actually resolved).
    const last = path[path.length - 1];
    if (last === "index.pb" || last === "index.min.json") path[path.length - 1] = "index.json";
    segments = [owner.toLowerCase(), repo.toLowerCase(), ...path];
  }
  return `${host}${parsed.port ? `:${parsed.port}` : ""}/${segments.join("/")}`;
}

/** The first of a typed address's candidates (repositoryIndexCandidates) that really is an index. */
export async function resolveRepositoryUrl(input: string): Promise<string> {
  const candidates = repositoryIndexCandidates(input);
  let lastError = new Error("Repository URL must use HTTPS");
  for (const candidate of candidates) {
    if (!isHttpsRepositoryUrl(candidate)) throw lastError;
    try {
      await fetchRepositoryIndex(candidate);
      return candidate;
    } catch (error) {
      // Not there (404), or not an index: the next spelling or usual place.
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw new Error(`No repository index found at ${input.trim()}`);
}

export async function fetchRepositoryResult(url: string): Promise<RepositoryFetchResult> {
  try {
    return { url, ok: true, extensions: await fetchRepositoryIndex(url) };
  } catch (error) {
    return { url, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function payloadUrlFor(manifestUrl: string): string {
  if (!manifestUrl.endsWith(MANIFEST_SUFFIX)) {
    throw new Error(`Manifest URL doesn't follow the <id>${MANIFEST_SUFFIX} convention: ${manifestUrl}`);
  }
  return manifestUrl.slice(0, -MANIFEST_SUFFIX.length) + ".js";
}

export async function fetchExtensionFiles(
  extension: MarketplaceExtension,
): Promise<{ manifestJson: string; jsPayload: string }> {
  const manifestJson = await getText(extension.manifestUrl, `manifest for '${extension.id}'`);
  const jsPayload = await getText(payloadUrlFor(extension.manifestUrl), `payload for '${extension.id}'`);
  return { manifestJson, jsPayload };
}

/** Basic-semver (x.y.z) comparison; a non-matching string never triggers an update prompt. */
export function isExtensionVersionNewer(remoteVersion: string, installedVersion: string): boolean {
  const remote = remoteVersion.trim().split(".").map(Number).filter((n) => !Number.isNaN(n));
  const installed = installedVersion.trim().split(".").map(Number).filter((n) => !Number.isNaN(n));
  if (remote.length === 0 || installed.length === 0) return false;
  for (let i = 0; i < Math.max(remote.length, installed.length); i++) {
    const comparison = (remote[i] ?? 0) - (installed[i] ?? 0);
    if (comparison !== 0) return comparison > 0;
  }
  return false;
}
