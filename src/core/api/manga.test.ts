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
import type { AnimeTitle, ChapterDownloadProgress, MangaChapter, MangaPage } from "@shared/types";
import type { ExtensionRuntime } from "../extensions/runtime";
import { cacheAnime } from "../offlineCache";
import {
  activeChapterDownloads,
  cancelChapterDownload,
  chaptersOf,
  clearReadProgress,
  continueReadingEntries,
  createMangaApi,
  getDownloadedChapter,
  listDownloadedChapters,
  listReadProgress,
  pagesOf,
  removeDownloadedChapter,
  removeMangaProgress,
  resumeChapterDownload,
  saveReadProgress,
  setChapterRead,
  startChapterDownload,
} from "./manga";

/** Resolves when an event matching `pick` lands (or after `ms`, whichever first). */
function waitFor<T>(events: T[], pick: (event: T) => boolean, ms = 15_000): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (events.some(pick) || Date.now() - started > ms) { clearInterval(timer); resolve(); }
    }, 10);
  });
}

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
  /** The in-memory file store; pass the same map the test holds so mocks can write to it. */
  files?: Map<string, Uint8Array>;
  /** Replaces the platform's fetchToFile for download tests. */
  fetchToFile?: (request: { url: string; filePath: string; signal?: AbortSignal }) => Promise<{ status: number; headers: Record<string, string[]>; bytesWritten: number }>;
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

  const files = options.files ?? new Map<string, Uint8Array>();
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
      remove: async (path: string) => {
        files.delete(path);
        for (const key of [...files.keys()]) if (key.startsWith(`${path}/`)) files.delete(key);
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
      // The signal MUST cross over: the pause/cancel tests gate on it (a mock that never sees
      // the abort blocks forever, and the run never pauses).
      fetchToFile: async (request: { url: string; filePath: string; signal?: AbortSignal }) => {
        if (options.fetchToFile) return options.fetchToFile(request);
        files.set(request.filePath, new Uint8Array([1, 2, 3]));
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

  return { runtime, files, events, setOffline: (value: boolean) => (offline = value) };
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
});

describe("downloaded chapter rows and offline reading", () => {
  it("serves a downloaded chapter's pages from disk, in reading order", async () => {
    const { runtime, files, events } = await setup({});
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c9", chapterNumber: "9", chapterTitle: "Chapter 9", mangaTitle: "Manga" });
    await waitFor(events, (event) => event.status === "done" && event.chapterId === "c9");
    const pages = await pagesOf(runtime, "apkm:1", "m1", "c9");
    expect(pages.map((page) => page.url)).toEqual(["/dl/Manga/Chapter 9/0001.jpg", "/dl/Manga/Chapter 9/0002.jpg"]);
    expect(files.has("/dl/Manga/Chapter 9/0001.jpg")).toBe(true);
  });

  it("records the row with the title cache's name, complete only when the run finished", async () => {
    const { runtime, events } = await setup({});
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c8", chapterNumber: "8", chapterTitle: "Chapter 8", mangaTitle: "Manga" });
    await waitFor(events, (event) => event.status === "done" && event.chapterId === "c8");
    const row = await getDownloadedChapter("apkm:1", "m1", "c8");
    expect(row).toMatchObject({ chapterId: "c8", pageCount: 2, complete: true, mangaTitle: "Test Manga", mangaPosterUrl: null });
    // The full list and the per-title list both carry it; other titles see nothing.
    expect((await listDownloadedChapters()).map((row) => row.chapterId)).toEqual(["c8"]);
    expect((await createMangaApi(runtime).downloadedChapters("apkm:1", "m1")).map((row) => row.chapterId)).toEqual(["c8"]);
    expect((await createMangaApi(runtime).downloadedChapters("apkm:1", "other"))).toEqual([]);
  });

  it("removeDownloadedChapter drops the row and the page files, and the source answers again", async () => {
    const { runtime, files, events } = await setup({});
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c7", chapterNumber: "7", chapterTitle: "Chapter 7", mangaTitle: "Manga" });
    await waitFor(events, (event) => event.status === "done" && event.chapterId === "c7");
    await removeDownloadedChapter("apkm:1", "m1", "c7");
    expect(await getDownloadedChapter("apkm:1", "m1", "c7")).toBeNull();
    expect(files.has("/dl/Manga/Chapter 7/0001.jpg")).toBe(false);
    expect((await pagesOf(runtime, "apkm:1", "m1", "c7"))[0].url).toBe("https://img.example/1.jpg");
  });

  it("an upstream rename can neither hide the pages nor orphan them - the row remembers its folder", async () => {
    // The job downloads under the title the page held ("Manga"); the cache then holds a DIFFERENT
    // name ("Renamed by the source"). Before the row recorded its folder, both the offline read
    // and the removal derived the folder from the cache's (new) name and missed the files.
    const { runtime, files, events } = await setup({});
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "c6", chapterNumber: "6", chapterTitle: "Chapter 6", mangaTitle: "Manga" });
    await waitFor(events, (event) => event.status === "done" && event.chapterId === "c6");
    await cacheAnime("apkm:1", "m1", { id: "m1", sourceId: "apkm:1", russianName: "Renamed by the source" } as AnimeTitle);
    // The reader still serves the pages the download put on disk.
    expect((await pagesOf(runtime, "apkm:1", "m1", "c6")).map((page) => page.url)).toEqual(["/dl/Manga/Chapter 6/0001.jpg", "/dl/Manga/Chapter 6/0002.jpg"]);
    // And removing the chapter takes its files with it, not a folder derived from the new name.
    await removeDownloadedChapter("apkm:1", "m1", "c6");
    expect(files.has("/dl/Manga/Chapter 6/0001.jpg")).toBe(false);
    expect(await getDownloadedChapter("apkm:1", "m1", "c6")).toBeNull();
  });
});

describe("pause, cancel, and the queue", () => {
  /** A latch: pages after the first block until release(), and aborts always win. A plain
   * `{ open }` flag cannot release a promise that already blocked, so it is a real latch. */
  function makeGate() {
    const waiters: (() => void)[] = [];
    return {
      released: false,
      release() {
        this.released = true;
        for (const wake of waiters.splice(0)) wake();
      },
      wait(signal?: AbortSignal) {
        if (this.released) return;
        return new Promise<void>((resolve, reject) => {
          waiters.push(resolve);
          signal?.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })));
        });
      },
    };
  }

  /** A fetcher whose pages after the first block until the gate releases, honoring aborts. */
  function gatedFetcher(files: Map<string, Uint8Array>, gate: ReturnType<typeof makeGate>) {
    return async ({ filePath, url, signal }: { filePath: string; url: string; signal?: AbortSignal }) => {
      if (!url.endsWith("/1.jpg")) await gate.wait(signal);
      files.set(filePath, new Uint8Array([1, 2, 3]));
      return { status: 200, headers: {}, bytesWritten: 3 };
    };
  }

  it("pauses mid-run, then resumes keeping the pages already on disk", async () => {
    const pages = [0, 1, 2, 3].map((i) => ({ index: i, url: `https://img.example/${i + 1}.jpg` }));
    const gate = makeGate();
    const files = new Map<string, Uint8Array>();
    const { runtime, events } = await setup({ pages, files, fetchToFile: gatedFetcher(files, gate) });
    const job = { sourceId: "apkm:1", mangaId: "m1", chapterId: "p1", chapterNumber: "1", chapterTitle: "Paused Chapter", mangaTitle: "Manga" };
    await startChapterDownload(runtime, job);
    // Page 1 lands alone; pages 2-4 sit behind the gate.
    await waitFor(events, (event) => event.status === "downloading" && event.chapterId === "p1" && (event.pagesDone ?? 0) >= 1);
    createMangaApi(runtime).pauseChapter("apkm:1", "m1", "p1");
    await waitFor(events, (event) => event.status === "paused" && event.chapterId === "p1");
    expect(files.has("/dl/Manga/Paused Chapter/0001.jpg")).toBe(true);

    // Resume: the gate opens, the run restarts, and the page already on disk is kept, not refetched.
    gate.release();
    await resumeChapterDownload(runtime, job);
    await waitFor(events, (event) => event.status === "done" && event.chapterId === "p1");
    const done = events.filter((event) => event.chapterId === "p1" && event.status === "done").at(-1);
    expect(done?.pagesDone).toBe(4);
    expect(files.has("/dl/Manga/Paused Chapter/0004.jpg")).toBe(true);
    expect(await getDownloadedChapter("apkm:1", "m1", "p1")).toMatchObject({ complete: true, pageCount: 4 });
  }, 30_000);

  it("cancels a queued chapter before it starts, and running ones mid-flight", async () => {
    // Three one-page chapters whose single fetch blocks forever until aborted: two run (the
    // concurrency cap), the third waits in the queue where a cancel takes it straight out.
    const gate = makeGate();
    const files = new Map<string, Uint8Array>();
    const { runtime, events } = await setup({
      files,
      pages: [{ index: 0, url: "https://img.example/9.jpg" }],
      fetchToFile: gatedFetcher(files, gate),
    });
    const jobOf = (id: string) => ({ sourceId: "apkm:1", mangaId: "m1", chapterId: id, chapterNumber: id, chapterTitle: `Chapter ${id}`, mangaTitle: "Manga" });
    await startChapterDownload(runtime, jobOf("q1"));
    await startChapterDownload(runtime, jobOf("q2"));
    await startChapterDownload(runtime, jobOf("q3"));
    await waitFor(events, (event) => event.chapterId === "q1" && event.status === "downloading");
    const live = activeChapterDownloads();
    expect(live.filter((job) => job.status === "downloading").map((job) => job.chapterId).sort()).toEqual(["q1", "q2"]);
    expect(live.filter((job) => job.status === "queued").map((job) => job.chapterId)).toEqual(["q3"]);

    // The queued one never starts: cancelling it leaves the two running ones alone.
    await cancelChapterDownload("apkm:1", "m1", "q3");
    expect(events.some((event) => event.chapterId === "q3" && event.status === "cancelled")).toBe(true);
    expect(activeChapterDownloads().some((job) => job.chapterId === "q3")).toBe(false);

    // The running ones cancel mid-fetch: their rows and events say cancelled, the queue drains.
    await cancelChapterDownload("apkm:1", "m1", "q1");
    await cancelChapterDownload("apkm:1", "m1", "q2");
    await waitFor(events, (event) => event.chapterId === "q2" && event.status === "cancelled");
    expect(activeChapterDownloads()).toEqual([]);
    expect(await getDownloadedChapter("apkm:1", "m1", "q1")).toBeNull();
  }, 30_000);

  it("a chapter asked for twice is queued once", async () => {
    const gate = makeGate();
    const files = new Map<string, Uint8Array>();
    const { runtime, events } = await setup({
      files,
      pages: [{ index: 0, url: "https://img.example/9.jpg" }],
      fetchToFile: gatedFetcher(files, gate),
    });
    const job = { sourceId: "apkm:1", mangaId: "m1", chapterId: "d1", chapterNumber: "1", chapterTitle: "Chapter d1", mangaTitle: "Manga" };
    await startChapterDownload(runtime, job);
    await startChapterDownload(runtime, job);
    expect(activeChapterDownloads().filter((entry) => entry.chapterId === "d1")).toHaveLength(1);
    // Clean up: let it run to done.
    gate.release();
    await waitFor(events, (event) => event.chapterId === "d1" && event.status === "done");
  }, 30_000);

  it("retries a rate-limited page after backing off, and the chapter still completes", async () => {
    const seen = new Set<string>();
    const files = new Map<string, Uint8Array>();
    const { runtime, events } = await setup({
      files,
      pages: [0, 1].map((i) => ({ index: i, url: `https://img.example/${i + 1}.jpg` })),
      // Every page is refused once with a 429, then served: the burst backoff covers exactly this.
      fetchToFile: async ({ filePath, url }: { filePath: string; url: string }) => {
        if (!seen.has(url)) {
          seen.add(url);
          throw new Error("HTTP 429");
        }
        files.set(filePath, new Uint8Array([1, 2, 3]));
        return { status: 200, headers: {}, bytesWritten: 3 };
      },
    });
    await startChapterDownload(runtime, { sourceId: "apkm:1", mangaId: "m1", chapterId: "r1", chapterNumber: "1", chapterTitle: "Chapter r1", mangaTitle: "Manga" });
    // The first retry waits 3s; give the whole run room for both pages' retries.
    await waitFor(events, (event) => event.chapterId === "r1" && (event.status === "done" || event.status === "error"), 25_000);
    expect(events.find((event) => event.chapterId === "r1" && event.status === "done")?.pagesDone).toBe(2);
  }, 30_000);
});

describe("progress removal", () => {
  it("removeMangaProgress drops every reading record of a title", async () => {
    await setup({});
    await saveReadProgress("apkm:1", "m1", "c1", 5, 20, false);
    await saveReadProgress("apkm:1", "m1", "c2", 9, 20, false);
    await saveReadProgress("apkm:1", "m2", "c1", 1, 10, false);
    await removeMangaProgress("apkm:1", "m1");
    expect(await listReadProgress("apkm:1", "m1")).toEqual([]);
    expect((await listReadProgress("apkm:1", "m2")).map((row) => row.mangaId)).toEqual(["m2"]);
  });

  it("clearReadProgress wipes a title for starting over, and the continue row goes with it", async () => {
    await setup({});
    await saveReadProgress("apkm:1", "m1", "c1", 5, 20, false);
    await clearReadProgress("apkm:1", "m1");
    expect(await continueReadingEntries(10)).toEqual([]);
  });
});
