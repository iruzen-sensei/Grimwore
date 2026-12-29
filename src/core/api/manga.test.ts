// The manga core API over a real migrated database (node:sqlite, as in downloads.test.ts):
// read progress upserts, the continue-reading rollup, chapter caching with offline fallback,
// and a full chapter download run against an in-memory file system.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { applyMigrations, type MigrationJournal } from "../db/migrate";
import { installPlatform } from "../platform";
import type { Platform } from "../../platform/types";
import type { ChapterDownloadProgress, MangaChapter, MangaPage } from "@shared/types";
import type { ExtensionRuntime } from "../extensions/runtime";
import {
  chaptersOf,
  continueReadingEntries,
  listReadProgress,
  pagesOf,
  saveReadProgress,
  setChapterRead,
  startChapterDownload,
  removeDownloadedChapter,
} from "./manga";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const migrationsDir = fileURLToPath(new URL("../db/migrations", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsDir}/meta/_journal.json`, "utf-8")) as MigrationJournal;
const sqlByTag = Object.fromEntries(
  readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).map((name) => [name.replace(/\.sql$/, ""), readFileSync(`${migrationsDir}/${name}`, "utf-8")]),
);

async function setup(options: {
  chapters?: MangaChapter[];
  pages?: MangaPage[];
  offline?: boolean;
  /** Replaces the platform's fetchToFile for download tests. */
  fetchToFile?: (request: { url: string; filePath: string }) => Promise<{ status: number; headers: Record<string, string[]>; bytesWritten: number }>;
}) {
  const sqlite = new DatabaseSync(":memory:");
  const values = (sql: string, params: unknown[]) => sqlite.prepare(sql).all(...(params as SQLInputValue[])).map((row) => Object.values(row));
  const db = drizzle(async (sql, params, method) => {
    if (method === "run") {
      sqlite.prepare(sql).run(...(params as SQLInputValue[]));
      return { rows: [] };
    }
    const rows = values(sql, params);
    return { rows: method === "get" ? (rows[0] as unknown as unknown[]) : rows };
  }, { schema });
  await applyMigrations(journal, sqlByTag, {
    exec: async (sql) => void sqlite.exec(sql),
    values: async (sql) => values(sql, []),
  }, async (text) => createHash("sha256").update(text).digest("hex"));

  const files = new Map<string, Uint8Array>();
  const events: ChapterDownloadProgress[] = [];
  const platform: Platform = {
    kind: "desktop",
    capabilities: { windowControls: true, zoom: true, discordPresence: false, hardwareAccelerationToggle: true, revealLogFolder: true },
    paths: { downloads: "/dl", database: "", extensions: "", logs: "" },
    files: {
      join: (...parts: string[]) => parts.join("/"),
      exists: async (path: string) => files.has(path),
      stat: async (path: string) => (files.has(path) ? { size: files.get(path)!.length, mtimeMs: 0, isDirectory: false } : null),
      list: async (dir: string) => [...files.keys()].filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1)).sort(),
      readText: async (_path: string) => "",
      writeText: async (_path: string) => undefined,
      readBytes: async (path: string) => files.get(path) ?? new Uint8Array(),
      writeBytes: async (path: string, data: Uint8Array) => void files.set(path, data),
      mkdir: async (_dir: string) => undefined,
      // Recursive, like the real platform's fs.rm(target, { recursive: true, force: true }).
      remove: async (path: string) => {
        for (const key of [...files.keys()]) if (key === path || key.startsWith(`${path}/`)) files.delete(key);
      },
      rename: async (from: string, to: string) => {
        if (files.has(from)) {
          files.set(to, files.get(from)!);
          files.delete(from);
        }
      },
    },
    http: { request: async (_request: unknown) => { throw new Error("http not used"); } },
    downloads: {
      fetchToFile: async ({ filePath, url }: { url: string; filePath: string }) => {
        if (options.fetchToFile) return options.fetchToFile({ url, filePath });
        files.set(filePath as string, new Uint8Array([1, 2, 3]));
        return { status: 200, headers: {}, bytesWritten: 3 };
      },
    },
    db: { get: () => db, checkpoint: async () => undefined, close: async () => undefined },
    events: { emit: (_channel: string, payload: unknown) => void events.push(payload as ChapterDownloadProgress), on: () => () => undefined },
  } as unknown as Platform;
  installPlatform(platform);

  const chapters = options.chapters ?? [
    { id: "c1", number: "1", title: "Chapter 1", scanlator: null, dateUploadedMs: null },
    { id: "c2", number: "2", title: "Chapter 2", scanlator: null, dateUploadedMs: null },
  ];
  const pages = options.pages ?? [
    { index: 0, url: "https://img.example/1.jpg" },
    { index: 1, url: "https://img.example/2.jpg" },
  ];
  let offline = options.offline ?? false;
  const runtime = {
    getChapterList: vi.fn(async () => {
      if (offline) throw new Error("source unreachable");
      return chapters;
    }),
    getPageList: vi.fn(async () => {
      if (offline) throw new Error("source unreachable");
      return pages;
    }),
    getById: vi.fn(async () => ({ id: "m1", sourceId: "apkm:1", originalName: "Test Manga" })),
  } as unknown as ExtensionRuntime;

  return { runtime, files, events, sqlite, setOffline: (value: boolean) => (offline = value) };
}

describe("read progress", () => {
  it("saves and reloads where reading stands", async () => {
    await setup({});
    await saveReadProgress("apkm:1", "m1", "c1", 3, 20, false);
    await saveReadProgress("apkm:1", "m1", "c1", 8, 20, false);
    const rows = await listReadProgress("apkm:1", "m1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ chapterId: "c1", page: 8, pages: 20, read: false });
  });

  it("never un-finishes a read chapter by reopening it", async () => {
    await setup({});
    await saveReadProgress("apkm:1", "m1", "c1", 20, 20, true);
    // Back to page 1 of the same chapter - still read.
    await saveReadProgress("apkm:1", "m1", "c1", 1, 20, false);
    const rows = await listReadProgress("apkm:1", "m1");
    expect(rows[0]).toMatchObject({ page: 1, read: true });
  });

  it("rolls one continue-reading entry per title, newest first", async () => {
    await setup({});
    await saveReadProgress("apkm:1", "m1", "c1", 5, 20, false);
    await saveReadProgress("apkm:2", "m2", "x1", 2, 10, false);
    await saveReadProgress("apkm:1", "m1", "c2", 9, 20, false);
    const entries = await continueReadingEntries(10);
    expect(entries).toHaveLength(2);
    // m1's newest row (c2) won the title's slot; both rows still exist per chapter.
    expect(entries.map((row) => row.mangaId)).toEqual(["m1", "m2"]);
    expect(entries[0].chapterId).toBe("c2");
  });

  it("marks a chapter read and unread as an explicit act", async () => {
    await setup({});
    await setChapterRead("apkm:1", "m1", "c1", true, 20);
    expect((await listReadProgress("apkm:1", "m1"))[0]).toMatchObject({ read: true, page: 20 });
    await setChapterRead("apkm:1", "m1", "c1", false, 20);
    expect((await listReadProgress("apkm:1", "m1"))[0]).toMatchObject({ read: false, page: 0 });
  });
});

describe("chapters and pages", () => {
  it("caches the chapter list and serves it offline", async () => {
    const { runtime, setOffline } = await setup({});
    const online = await chaptersOf(runtime, "apkm:1", "m1");
    expect(online.map((chapter) => chapter.id)).toEqual(["c1", "c2"]);
    setOffline(true);
    const cached = await chaptersOf(runtime, "apkm:1", "m1");
    expect(cached.map((chapter) => chapter.id)).toEqual(["c1", "c2"]);
  });

  it("fails loud when nothing was ever cached", async () => {
    const { runtime } = await setup({ offline: true });
    await expect(chaptersOf(runtime, "apkm:1", "m1")).rejects.toThrow("source unreachable");
  });

  it("serves pages from the source, and from disk once downloaded", async () => {
    const { runtime } = await setup({});
    const online = await pagesOf(runtime, "apkm:1", "m1", "c1");
    expect(online).toEqual([
      { index: 0, url: "https://img.example/1.jpg" },
      { index: 1, url: "https://img.example/2.jpg" },
    ]);
  });
});

describe("chapter downloads", () => {
  it("fetches the pages over several connections at once and lands them all", async () => {
    // More pages than the default 4 connections, each fetch held briefly so the test can see
    // several in flight together - the thing the parallel fetcher exists to do.
    const pages = Array.from({ length: 8 }, (_, i) => ({ index: i, url: `https://img.example/${i + 1}.jpg` }));
    let inFlight = 0;
    let peak = 0;
    const { runtime, events, files } = await setup({
      pages,
      fetchToFile: async ({ filePath }) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        files.set(filePath, new Uint8Array([1, 2, 3]));
        return { status: 200, headers: {}, bytesWritten: 3 };
      },
    });
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c1", chapterNumber: "1", chapterTitle: "Chapter 1", mangaTitle: "Manga" });
    // startChapterDownload resolves once the job is queued; the chapter itself lands
    // asynchronously, so wait for its "done" event.
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (events.some((event) => event.status === "done" || event.status === "error")) resolve();
      }, 10);
      setTimeout(() => { clearInterval(timer); resolve(); }, 5_000);
    });
    const done = events.find((event) => event.status === "done");
    expect(done?.pagesDone).toBe(8);
    expect(done?.pagesTotal).toBe(8);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("rides out a page answered by a 504 and still lands the whole chapter", { timeout: 30_000 }, async () => {
    // The site hiccuping on one page of a burst - the same 429/50x backoff the fetcher's
    // connection-count test above runs beside. The first fetch of page 3 is answered 504; the
    // retry's real 3s backoff is what the timeout allows for.
    const pages = Array.from({ length: 4 }, (_, i) => ({ index: i, url: `https://img.example/${i + 1}.jpg` }));
    const failed = new Set<string>();
    const { runtime, events, files } = await setup({
      pages,
      fetchToFile: async ({ url, filePath }) => {
        if (url.endsWith("/3.jpg") && !failed.has(url)) {
          failed.add(url);
          throw new Error("HTTP 504");
        }
        files.set(filePath, new Uint8Array([1, 2, 3]));
        return { status: 200, headers: {}, bytesWritten: 3 };
      },
    });
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c1", chapterNumber: "1", chapterTitle: "Chapter 1", mangaTitle: "Manga" });
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (events.some((event) => event.status === "done" || event.status === "error")) resolve();
      }, 10);
      setTimeout(() => { clearInterval(timer); resolve(); }, 20_000);
    });
    const done = events.find((event) => event.status === "done");
    expect(done?.pagesDone).toBe(4);
    // All four pages, the 504'd one included, landed on disk.
    expect([...files.keys()].filter((path) => path.startsWith("/dl/"))).toHaveLength(4);
  });
});

// The folder a chapter's pages live in must be the one the DOWNLOAD wrote them to - recorded in
// the row - not one re-derived at read time from the title cache's current spelling of the
// title. A cache miss made the old derivation look in downloads/<mangaId>/ (a UUID as a folder
// name, never written), so the reader silently refetched online and errored offline, and
// removal deleted a folder that never existed, orphaning the pages.
describe("downloaded chapter folders", () => {
  const done = (events: ChapterDownloadProgress[]) =>
    new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (events.some((event) => event.status === "done" || event.status === "error")) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
      setTimeout(() => {
        clearInterval(timer);
        resolve();
      }, 5_000);
    });

  it("opens a downloaded chapter offline even when the title cache has no entry for it", async () => {
    const { runtime, events, sqlite, setOffline } = await setup({});
    // The download is started with the title page's own name; the runtime would later report a
    // different one, and the cache row can be gone entirely (cleared, evicted, never written).
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c1", chapterNumber: "1", chapterTitle: "Chapter 1", mangaTitle: "Manga" });
    await done(events);
    sqlite.exec("DELETE FROM cached_anime");
    setOffline(true);

    const callsBefore = (runtime.getPageList as ReturnType<typeof vi.fn>).mock.calls.length;
    const pages = await pagesOf(runtime, "apkm:1", "m1", "c1");
    // The pages come from disk, in the folder the download itself wrote to.
    expect(pages).toHaveLength(2);
    expect(pages.every((page) => page.url.startsWith("/dl/Manga/Chapter 1/"))).toBe(true);
    // Not a silent online refetch: the source was never asked again.
    expect((runtime.getPageList as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
  });

  it("removes the folder the pages actually live in, not a re-derived one", async () => {
    const { runtime, events, files, sqlite } = await setup({});
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c1", chapterNumber: "1", chapterTitle: "Chapter 1", mangaTitle: "Manga" });
    await done(events);
    sqlite.exec("DELETE FROM cached_anime");

    await removeDownloadedChapter("apkm:1", "m1", "c1");
    expect([...files.keys()].filter((path) => path.startsWith("/dl/"))).toHaveLength(0);
  });

  it("a row from before the folder was recorded keeps the legacy derivation (cache-aligned)", async () => {
    const { runtime, events, sqlite } = await setup({});
    // Written with the same name the cache holds, as every pre-0025 row effectively was.
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c1", chapterNumber: "1", chapterTitle: "Chapter 1", mangaTitle: "Test Manga" });
    await done(events);
    sqlite.exec("UPDATE downloaded_chapters SET dir = NULL");

    const pages = await pagesOf(runtime, "apkm:1", "m1", "c1");
    expect(pages).toHaveLength(2);
    expect(pages.every((page) => page.url.startsWith("/dl/Test Manga/Chapter 1/"))).toBe(true);
  });
});
