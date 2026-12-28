// The manga half of the app: chapter lists and pages from a MANGA-capable source, where reading
// stands, and chapter downloads. The reading counterpart of sources.ts + downloads.ts, one file:
// everything shares the same three tables (see db/schema.ts) and the same "cachedAnime serves
// manga titles too" convention - a manga id is just a title id, so the offline title cache, the
// poster cache and the library all work on it unchanged.
import { and, eq } from "drizzle-orm";
import { getPlatform } from "../platform";
import { cachedAnime, cachedChapters, downloadedChapters, readProgress } from "../db/schema";
import type { ExtensionRuntime } from "../extensions/runtime";
import { fetchPiecesInParallel, type ParallelPiece } from "./downloadParallel";
import { orderChaptersForReading } from "./chapterOrder";

const getDb = () => getPlatform().db.get();
import { cacheAnime, getCachedAnime } from "../offlineCache";
import { logger } from "../logger";
import { IPC } from "@shared/ipc";
import type { HibikiApi } from "@shared/hibikiApi";
import type {
  ActiveChapterDownload,
  AnimeTitle,
  ChapterDownloadProgress,
  DownloadedChapter,
  MangaChapter,
  MangaPage,
  ReadProgress,
} from "@shared/types";

// --- read progress ---------------------------------------------------------------------------------

/** Where reading stands in every chapter of a title. */
export async function listReadProgress(sourceId: string, mangaId: string): Promise<ReadProgress[]> {
  const rows = await getDb()
    .select()
    .from(readProgress)
    .where(and(eq(readProgress.sourceId, sourceId), eq(readProgress.mangaId, mangaId)))
    .all();
  return rows as ReadProgress[];
}

/** The chapter each title is in the middle of, newest activity first - the home page's
 * continue-reading row, like watchProgress does for episodes. */
export async function continueReadingEntries(limit: number): Promise<ReadProgress[]> {
  const rows = (await getDb().select().from(readProgress).all()) as ReadProgress[];
  const newest = new Map<string, ReadProgress>();
  for (const row of rows) {
    const key = `${row.sourceId}|${row.mangaId}`;
    const known = newest.get(key);
    // A tie on updatedAt (two saves inside one clock tick) goes to the further-read page: the
    // later write in a burst is the one that matters, and page order tracks it exactly.
    if (!known || row.updatedAt > known.updatedAt || (row.updatedAt === known.updatedAt && row.page >= known.page)) newest.set(key, row);
  }
  return [...newest.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

/** Saves where reading stands: the page last shown, and whether the chapter is finished. */
export async function saveReadProgress(sourceId: string, mangaId: string, chapterId: string, page: number, pages: number, read: boolean): Promise<void> {
  const existing = await getDb()
    .select()
    .from(readProgress)
    .where(and(eq(readProgress.sourceId, sourceId), eq(readProgress.mangaId, mangaId), eq(readProgress.chapterId, chapterId)))
    .get();
  // Reopening a finished chapter never un-finishes it: reading is marked done on the last page,
  // and unreading is an explicit act on the title page.
  const stillRead = read || (existing?.read ?? false);
  await getDb()
    .insert(readProgress)
    .values({ sourceId, mangaId, chapterId, page, pages, read: stillRead, updatedAt: Date.now() })
    .onConflictDoUpdate({
      target: [readProgress.sourceId, readProgress.mangaId, readProgress.chapterId],
      set: { page, pages, read: stillRead, updatedAt: Date.now() },
    })
    .run();
}

/** Drops every reading record of a title: the history page's "remove this manga". The
 * downloaded chapters, if any, are not touched - only where reading stood. */
export async function removeMangaProgress(sourceId: string, mangaId: string): Promise<void> {
  await getDb().delete(readProgress).where(and(eq(readProgress.sourceId, sourceId), eq(readProgress.mangaId, mangaId))).run();
}

/** Marks a whole chapter read or unread in one act, from the title page's chapter list. */
export async function setChapterRead(sourceId: string, mangaId: string, chapterId: string, read: boolean, pages = 0): Promise<void> {
  const existing = await getDb()
    .select()
    .from(readProgress)
    .where(and(eq(readProgress.sourceId, sourceId), eq(readProgress.mangaId, mangaId), eq(readProgress.chapterId, chapterId)))
    .get();
  const page = read ? Math.max(existing?.page ?? 0, pages || 1) : 0;
  const total = pages || existing?.pages || 0;
  await getDb()
    .insert(readProgress)
    .values({ sourceId, mangaId, chapterId, page, pages: total, read, updatedAt: Date.now() })
    .onConflictDoUpdate({
      target: [readProgress.sourceId, readProgress.mangaId, readProgress.chapterId],
      set: { page, pages: total, read, updatedAt: Date.now() },
    })
    .run();
}

/** Wipes a title's reading history (library removal, starting over). */
export async function clearReadProgress(sourceId: string, mangaId: string): Promise<void> {
  await getDb()
    .delete(readProgress)
    .where(and(eq(readProgress.sourceId, sourceId), eq(readProgress.mangaId, mangaId)))
    .run();
}

// --- chapter lists and pages ------------------------------------------------------------------------

/** A title's chapters from its cache, or null when there is none (offline with nothing cached). */
export async function getCachedChapters(sourceId: string, mangaId: string): Promise<MangaChapter[] | null> {
  const row = await getDb()
    .select()
    .from(cachedChapters)
    .where(and(eq(cachedChapters.sourceId, sourceId), eq(cachedChapters.mangaId, mangaId)))
    .get();
  if (!row) return null;
  try {
    return JSON.parse(row.chaptersJson) as MangaChapter[];
  } catch {
    return null;
  }
}

/** A chapter's own row, or null - the internal key into everything the row records. */
async function downloadedChapterRow(sourceId: string, mangaId: string, chapterId: string): Promise<typeof downloadedChapters.$inferSelect | null> {
  return (await getDb()
    .select()
    .from(downloadedChapters)
    .where(and(eq(downloadedChapters.sourceId, sourceId), eq(downloadedChapters.mangaId, mangaId), eq(downloadedChapters.chapterId, chapterId)))
    .get()) ?? null;
}

/** The folder a downloaded chapter's pages live in. The row's own record is the truth - it was
 * written by the run that put the files there. Rows from before the column existed carry null
 * and fall back to the old derivation (the title cache's name), which is exactly what the read
 * side did then, so their behavior does not change. */
async function downloadedChapterDir(row: typeof downloadedChapters.$inferSelect, titles: Map<string, { title: string; posterUrl: string | null }>): Promise<string> {
  if (row.chapterDir) return row.chapterDir;
  const cached = titles.get(`${row.sourceId}|${row.mangaId}`);
  return chapterDir(cached?.title ?? row.mangaId, row.chapterTitle);
}

async function cacheChapterList(sourceId: string, mangaId: string, chapters: MangaChapter[]): Promise<void> {
  await getDb()
    .insert(cachedChapters)
    .values({ sourceId, mangaId, chaptersJson: JSON.stringify(chapters), cachedAt: Date.now() })
    .onConflictDoUpdate({
      target: [cachedChapters.sourceId, cachedChapters.mangaId],
      set: { chaptersJson: JSON.stringify(chapters), cachedAt: Date.now() },
    })
    .run();
}

/** The chapter list of a manga title, in story order (see chapterOrder.ts); whatever loads is
 *  cached for offline use. */
export async function chaptersOf(runtime: ExtensionRuntime, sourceId: string, mangaId: string): Promise<MangaChapter[]> {
  try {
    const chapters = await runtime.getChapterList(sourceId, mangaId);
    if (chapters.length > 0) await cacheChapterList(sourceId, mangaId, chapters);
    return orderChaptersForReading(chapters);
  } catch (error) {
    // The source is unreachable - the cached list stands in, as cachedAnime does for the title.
    const cached = await getCachedChapters(sourceId, mangaId);
    if (cached && cached.length > 0) {
      logger.info("manga", `${sourceId}/${mangaId}: chapter list served from cache (${cached.length} chapters)`);
      return orderChaptersForReading(cached);
    }
    throw error;
  }
}

/** A chapter's pages for reading. A download answers first (reading offline): its files, listed
 * from disk in reading order, as plain file paths the renderer turns into urls exactly like a
 * downloaded episode's video. Otherwise the source's page list, its urls already proxied by the
 * APK host with the source's own headers. */
export async function pagesOf(runtime: ExtensionRuntime, sourceId: string, mangaId: string, chapterId: string): Promise<MangaPage[]> {
  const row = await downloadedChapterRow(sourceId, mangaId, chapterId);
  if (row) {
    const dir = await downloadedChapterDir(row, await cachedTitlesMap());
    const names = (await getPlatform().files.list(dir)).sort();
    if (names.length > 0) {
      return names.map((name, index) => ({ index, url: getPlatform().files.join(dir, name) }));
    }
  }
  return runtime.getPageList(sourceId, mangaId, chapterId);
}

// --- chapter downloads -------------------------------------------------------------------------------

function chapterKey(sourceId: string, mangaId: string, chapterId: string): string {
  return `${sourceId}|${mangaId}|${chapterId}`;
}

/** Where a chapter's pages live: the downloads folder, under the manga's own folder, beside the
 * episode videos (one tree on the "Downloaded" screen). */
function chapterDir(mangaTitle: string, chapterTitle: string): string {
  const { files, paths } = getPlatform();
  const safe = (name: string, fallback: string) => name.replace(/[\\/:*?"<>|]/g, "_").trim() || fallback;
  return files.join(paths.downloads, safe(mangaTitle, "manga"), safe(chapterTitle, "chapter"));
}

function pageFileName(index: number, url: string): string {
  let ext = "jpg";
  try {
    const path = new URL(url).pathname.toLowerCase();
    for (const known of ["png", "gif", "webp", "avif", "jpeg"]) {
      if (path.endsWith(`.${known}`)) {
        ext = known === "jpeg" ? "jpg" : known;
        break;
      }
    }
  } catch {
    /* not a plain URL - .jpg it is */
  }
  return `${String(index + 1).padStart(4, "0")}.${ext}`;
}

/** The chapter-row shape the downloads screen lists; names and posters come from the title
 * cache, as episodes' do (see offlineCache.listDownloadedEpisodes). */
function toDownloadedChapter(row: typeof downloadedChapters.$inferSelect, titles: Map<string, { title: string; posterUrl: string | null }>): DownloadedChapter {
  const cached = titles.get(`${row.sourceId}|${row.mangaId}`);
  return {
    sourceId: row.sourceId,
    mangaId: row.mangaId,
    chapterId: row.chapterId,
    chapterNumber: row.chapterNumber,
    chapterTitle: row.chapterTitle,
    pageCount: row.pageCount,
    fileSizeBytes: row.fileSizeBytes,
    downloadedAt: row.downloadedAt,
    complete: row.complete === 1,
    mangaTitle: cached?.title ?? row.mangaId,
    mangaPosterUrl: cached?.posterUrl ?? null,
  };
}

async function cachedTitlesMap(): Promise<Map<string, { title: string; posterUrl: string | null }>> {
  const rows = await getDb().select().from(cachedAnime).all();
  const map = new Map<string, { title: string; posterUrl: string | null }>();
  for (const row of rows) {
    try {
      const anime = JSON.parse(row.animeJson) as AnimeTitle;
      map.set(`${row.sourceId}|${row.animeId}`, {
        title: anime.russianName || anime.englishName || anime.originalName || row.animeId,
        posterUrl: anime.posterUrl ?? null,
      });
    } catch {
      /* a cache row that cannot be read is skipped */
    }
  }
  return map;
}

export async function getDownloadedChapter(sourceId: string, mangaId: string, chapterId: string): Promise<DownloadedChapter | null> {
  const row = await downloadedChapterRow(sourceId, mangaId, chapterId);
  if (!row) return null;
  return toDownloadedChapter(row, await cachedTitlesMap());
}

/** The full manga downloads list, newest first. */
export async function listDownloadedChapters(): Promise<DownloadedChapter[]> {
  const [rows, titles] = await Promise.all([
    getDb().select().from(downloadedChapters).all() as Promise<(typeof downloadedChapters.$inferSelect)[]>,
    cachedTitlesMap(),
  ]);
  return rows.map((row) => toDownloadedChapter(row, titles)).sort((a, b) => b.downloadedAt - a.downloadedAt);
}

/** Every downloaded chapter of one title (its chapter list's download markers). */
export async function downloadedChaptersOf(sourceId: string, mangaId: string): Promise<DownloadedChapter[]> {
  const [rows, titles] = await Promise.all([
    getDb()
      .select()
      .from(downloadedChapters)
      .where(and(eq(downloadedChapters.sourceId, sourceId), eq(downloadedChapters.mangaId, mangaId)))
      .all(),
    cachedTitlesMap(),
  ]);
  return rows.map((row) => toDownloadedChapter(row, titles));
}

interface ChapterJob {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  chapterNumber: string;
  chapterTitle: string;
  mangaTitle: string;
}

interface ChapterState extends ChapterJob {
  controller: AbortController;
  cancelled: boolean;
  paused: boolean;
  pagesDone: number;
  pagesTotal: number;
  /** Pages already on disk when the job started again (a retried chapter keeps its files). */
  existingPages: Set<string>;
}

const activeChapters = new Map<string, ChapterState>();
const chapterQueue: ChapterJob[] = [];
let runningChapterJobs = 0;
/** Chapter pages are small; two at a time keeps the queue moving without crowding episodes. */
const MAX_CONCURRENT_CHAPTER_JOBS = 2;

/** What is running or queued right now, in the order it was asked for. */
export function activeChapterDownloads(): ActiveChapterDownload[] {
  const running = [...activeChapters.values()].map((state) => ({
    sourceId: state.sourceId,
    mangaId: state.mangaId,
    chapterId: state.chapterId,
    chapterNumber: state.chapterNumber,
    chapterTitle: state.chapterTitle,
    mangaTitle: state.mangaTitle,
    status: state.paused ? ("paused" as const) : ("downloading" as const),
    percent: state.pagesTotal > 0 ? Math.round((state.pagesDone / state.pagesTotal) * 100) : 0,
  }));
  const queued = chapterQueue.map((job) => ({ ...job, status: "queued" as const, percent: 0 }));
  return [...running, ...queued];
}

function sendChapter(progress: ChapterDownloadProgress): void {
  getPlatform().events.emit(IPC.downloadsProgress, progress);
}

/** A page fetched, retried when the site rate-limits a burst: a whole chapter arriving a few
 *  connections at a time is exactly the traffic AchyManga-class sites 429 first (a whole-title
 *  batch then loses its later chapters to a limit the earlier ones tripped). Backoff and try
 *  again rather than failing the chapter - the piece is either whole on disk or retried from
 *  scratch, which is the guarantee the parallel fetcher is built on. */
async function fetchPageWithBackoff(url: string, filePath: string, signal: AbortSignal | undefined): Promise<void> {
  const delays = [3_000, 9_000];
  for (let attempt = 0; ; attempt++) {
    try {
      await getPlatform().downloads.fetchToFile({ url, filePath, append: false, buffered: true, signal });
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const rateLimited = /HTTP 429|HTTP 50[234]/.test(message);
      if (!rateLimited || attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException ? error.name === "AbortError" : (error as { name?: string })?.name === "AbortError";
}

async function runChapterDownload(state: ChapterState, runtime: ExtensionRuntime): Promise<void> {
  const key = chapterKey(state.sourceId, state.mangaId, state.chapterId);
  const label = `${state.mangaTitle}: ${state.chapterTitle}`;
  try {
    sendChapter({ sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "downloading", percent: state.pagesDone > 0 ? 1 : 0, pagesDone: state.pagesDone, pagesTotal: state.pagesTotal });
    const pages = await runtime.getPageList(state.sourceId, state.mangaId, state.chapterId);
    if (pages.length === 0) throw new Error("the source listed no pages");
    state.pagesTotal = pages.length;
    const { files } = getPlatform();
    // A retried chapter keeps the folder its earlier run already wrote to (a row exists from the
    // first page on): a title renamed between runs must not split one chapter across two folders.
    // The row's recorded dir is also what the reader and the removal use, so once written here it
    // is the single truth - the derivation below only names a folder no row has named yet.
    const existingRow = await downloadedChapterRow(state.sourceId, state.mangaId, state.chapterId);
    const dir = existingRow?.chapterDir ?? chapterDir(state.mangaTitle, state.chapterTitle);
    await files.mkdir(dir);
    let bytes = 0;
    // The pages, fetched over several connections at once (see downloadParallel.ts): each page
    // into its own final file - pages are not concatenated - with the progress, the byte count
    // and the chapter's row updated in order as each lands. A page that already exists (a
    // retried chapter) is left as it is: the fetcher's exists-check skips its fetch, and the
    // stitcher still counts it, exactly as the sequential loop's existing-pages branch did.
    state.pagesDone = 0;
    const pieces: ParallelPiece[] = pages.map((page) => {
      const name = pageFileName(page.index, page.url);
      return {
        index: page.index,
        path: files.join(dir, name),
        overwrite: true,
        fetch: async () => {
          await fetchPageWithBackoff(page.url, files.join(dir, name), state.controller.signal);
        },
      };
    });
    await fetchPiecesInParallel({
      pieces,
      signal: state.controller.signal,
      // Pages land in their final place already; "stitching" is only the bookkeeping.
      appendPiece: async (piece) => {
        // The page's size, from the file itself: a freshly fetched page's and a pre-existing
        // one's both count toward the chapter's recorded size.
        bytes += (await files.stat(piece.path))?.size ?? 0;
        state.pagesDone++;
        sendChapter({
          sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "downloading",
          percent: Math.round((state.pagesDone / pages.length) * 100), pagesDone: state.pagesDone, pagesTotal: pages.length,
        });
        // The row is written as each page lands, so a paused or failed download keeps what it
        // saved and the reader serves those very pages offline.
        await recordDownloadedChapter({
          sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId,
          chapterNumber: state.chapterNumber, chapterTitle: state.chapterTitle,
          pageCount: pages.length, fileSizeBytes: bytes, complete: false, dir,
        });
      },
    });
    // The title's own details go to the offline cache the way an episode download does, so the
    // title page (and the downloads screen's poster) works with the source unreachable.
    await cacheMangaTitle(runtime, state.sourceId, state.mangaId);
    // Whole, at last: the row's complete flag flips (every earlier write said false, so an
    // interrupted chapter never wore a finished chapter's badge).
    await recordDownloadedChapter({
      sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId,
      chapterNumber: state.chapterNumber, chapterTitle: state.chapterTitle,
      pageCount: pages.length, fileSizeBytes: bytes, complete: true, dir,
    });
    activeChapters.delete(key);
    logger.info("download", `${label}: ${pages.length} pages, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
    sendChapter({ sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "done", percent: 100, pagesDone: pages.length, pagesTotal: pages.length });
  } catch (error) {
    const aborted = isAbortError(error);
    activeChapters.delete(key);
    if (aborted && state.cancelled) {
      await removeDownloadedChapter(state.sourceId, state.mangaId, state.chapterId);
      sendChapter({ sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "cancelled", percent: 0 });
    } else if (aborted) {
      sendChapter({
        sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "paused",
        percent: state.pagesTotal > 0 ? Math.round((state.pagesDone / state.pagesTotal) * 100) : 0,
        pagesDone: state.pagesDone, pagesTotal: state.pagesTotal,
      });
    } else {
      logger.warn("download", `${label}: failed: ${error instanceof Error ? error.message : String(error)}`);
      sendChapter({ sourceId: state.sourceId, mangaId: state.mangaId, chapterId: state.chapterId, status: "error", percent: 0, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

/** Saves (or updates) a chapter download row. */
async function recordDownloadedChapter(entry: {
  sourceId: string; mangaId: string; chapterId: string; chapterNumber: string; chapterTitle: string; pageCount: number; fileSizeBytes: number;
  complete: boolean;
  /** Where the run is putting this chapter's pages (see downloadedChapterDir). */
  dir: string;
}): Promise<void> {
  await getDb()
    .insert(downloadedChapters)
    .values({ ...entry, complete: entry.complete ? 1 : 0, chapterDir: entry.dir, downloadedAt: Date.now() })
    .onConflictDoUpdate({
      target: [downloadedChapters.sourceId, downloadedChapters.mangaId, downloadedChapters.chapterId],
      set: {
        chapterNumber: entry.chapterNumber,
        chapterTitle: entry.chapterTitle,
        pageCount: entry.pageCount,
        fileSizeBytes: entry.fileSizeBytes,
        downloadedAt: Date.now(),
        complete: entry.complete ? 1 : 0,
        chapterDir: entry.dir,
      },
    })
    .run();
}

async function cacheMangaTitle(runtime: ExtensionRuntime, sourceId: string, mangaId: string): Promise<void> {
  try {
    const existing = await getCachedAnime(sourceId, mangaId);
    if (existing) return;
    const title = await runtime.getById(sourceId, mangaId);
    await cacheAnime(sourceId, mangaId, title);
  } catch {
    /* the poster stays unknown; the download itself succeeded */
  }
}

function pumpChapterQueue(runtime: ExtensionRuntime): void {
  while (runningChapterJobs < MAX_CONCURRENT_CHAPTER_JOBS && chapterQueue.length > 0) {
    const job = chapterQueue.shift()!;
    const key = chapterKey(job.sourceId, job.mangaId, job.chapterId);
    const state: ChapterState = { ...job, controller: new AbortController(), cancelled: false, paused: false, pagesDone: 0, pagesTotal: 0, existingPages: new Set() };
    activeChapters.set(key, state);
    runningChapterJobs++;
    // Which pages already exist decides what the run skips; read before the first fetch.
    void (async () => {
      try {
        const dir = chapterDir(job.mangaTitle, job.chapterTitle);
        const names = await getPlatform().files.list(dir);
        state.existingPages = new Set(names);
        state.pagesDone = names.length;
      } catch {
        /* nothing there yet - a fresh chapter */
      }
      await runChapterDownload(state, runtime);
    })().finally(() => {
      runningChapterJobs--;
      pumpChapterQueue(runtime);
    });
  }
}

export async function startChapterDownload(runtime: ExtensionRuntime, job: ChapterJob): Promise<void> {
  const key = chapterKey(job.sourceId, job.mangaId, job.chapterId);
  if (activeChapters.has(key) || chapterQueue.some((queued) => chapterKey(queued.sourceId, queued.mangaId, queued.chapterId) === key)) return;
  chapterQueue.push(job);
  sendChapter({ sourceId: job.sourceId, mangaId: job.mangaId, chapterId: job.chapterId, status: "queued", percent: 0, pagesDone: 0, pagesTotal: 0 });
  pumpChapterQueue(runtime);
}

export function pauseChapterDownload(sourceId: string, mangaId: string, chapterId: string): void {
  const state = activeChapters.get(chapterKey(sourceId, mangaId, chapterId));
  if (state) {
    state.paused = true;
    state.controller.abort();
    return;
  }
  const index = chapterQueue.findIndex((job) => chapterKey(job.sourceId, job.mangaId, job.chapterId) === chapterKey(sourceId, mangaId, chapterId));
  if (index >= 0) {
    chapterQueue.splice(index, 1);
    sendChapter({ sourceId, mangaId, chapterId, status: "cancelled", percent: 0 });
  }
}

export async function resumeChapterDownload(runtime: ExtensionRuntime, job: ChapterJob): Promise<void> {
  const state = activeChapters.get(chapterKey(job.sourceId, job.mangaId, job.chapterId));
  if (state && state.paused) {
    state.paused = false;
    state.controller = new AbortController();
    return;
  }
  // Not running: a new job for the same chapter, which keeps the pages already on disk.
  await startChapterDownload(runtime, job);
}

export async function cancelChapterDownload(sourceId: string, mangaId: string, chapterId: string): Promise<void> {
  pauseChapterDownload(sourceId, mangaId, chapterId);
  const state = activeChapters.get(chapterKey(sourceId, mangaId, chapterId));
  if (state) {
    state.cancelled = true;
    state.controller.abort();
  }
  await removeDownloadedChapter(sourceId, mangaId, chapterId);
}

/** Drops the row and the chapter's folder of page files. */
export async function removeDownloadedChapter(sourceId: string, mangaId: string, chapterId: string): Promise<void> {
  const row = await getDb()
    .select()
    .from(downloadedChapters)
    .where(and(eq(downloadedChapters.sourceId, sourceId), eq(downloadedChapters.mangaId, mangaId), eq(downloadedChapters.chapterId, chapterId)))
    .get();
  await getDb()
    .delete(downloadedChapters)
    .where(and(eq(downloadedChapters.sourceId, sourceId), eq(downloadedChapters.mangaId, mangaId), eq(downloadedChapters.chapterId, chapterId)))
    .run();
  if (row) {
    const dir = await downloadedChapterDir(row, await cachedTitlesMap());
    await getPlatform().files.remove(dir).catch(() => undefined);
  }
}

// --- the window.hibiki.manga surface ------------------------------------------------------------------

/** Everything above, shaped as the renderer's hibiki.manga (see HibikiApi). */
export function createMangaApi(runtime: ExtensionRuntime): HibikiApi["manga"] {
  return {
    chapters: (sourceId, mangaId) => chaptersOf(runtime, sourceId, mangaId),
    pages: (sourceId, mangaId, chapterId) => pagesOf(runtime, sourceId, mangaId, chapterId),
    progress: listReadProgress,
    saveProgress: saveReadProgress,
    setChapterRead,
    continueReading: (limit = 20) => continueReadingEntries(limit),
    downloadChapter: (request) =>
      startChapterDownload(runtime, {
        sourceId: request.sourceId, mangaId: request.mangaId, chapterId: request.chapterId,
        chapterNumber: request.chapterNumber, chapterTitle: request.chapterTitle, mangaTitle: request.mangaTitle,
      }),
    pauseChapter: async (sourceId, mangaId, chapterId) => pauseChapterDownload(sourceId, mangaId, chapterId),
    resumeChapter: (request) =>
      resumeChapterDownload(runtime, {
        sourceId: request.sourceId, mangaId: request.mangaId, chapterId: request.chapterId,
        chapterNumber: request.chapterNumber, chapterTitle: request.chapterTitle, mangaTitle: request.mangaTitle,
      }),
    cancelChapter: async (sourceId, mangaId, chapterId) => cancelChapterDownload(sourceId, mangaId, chapterId),
    removeMangaProgress,
    downloadedChapters: (sourceId, mangaId) => (sourceId && mangaId ? downloadedChaptersOf(sourceId, mangaId) : listDownloadedChapters()),
    activeChapterDownloads: async () => activeChapterDownloads(),
    removeChapter: removeDownloadedChapter,
  };
}
