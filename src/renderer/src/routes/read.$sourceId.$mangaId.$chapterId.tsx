import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { BookOpen, Check, ChevronLeft, ChevronRight, Loader2, List, Maximize, Minimize, RotateCw, Settings2, TriangleAlert, X } from "lucide-react";
import { hibiki } from "@/lib/hibiki";
import { readerPageSrc } from "@/lib/readerPage";
import { cn } from "@/lib/cn";
import { BottomSheet } from "@/components/BottomSheet";
import type { MangaChapter, MangaPage, ReadProgress } from "@shared/types";

export const Route = createFileRoute("/read/$sourceId/$mangaId/$chapterId")({
  component: ReaderRoute,
});

/** Reading settings persist per person, not per session - the same place the app keeps its player
 * preferences (see stores/playerSelectionStore for the pattern). The set is Mihon's reader minus
 * what only matters on a phone GPU: mode (continuous strip or one page at a time), reading
 * direction, and how a paged page is fitted to the screen. */
interface ReaderSettings {
  mode: "webtoon" | "paged";
  direction: "ltr" | "rtl";
  fit: "screen" | "width" | "height" | "original";
}

const SETTINGS_KEY = "hibiki-reader-settings";
const FIT_VALUES = ["screen", "width", "height", "original"] as const;

function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
      if (parsed.mode === "webtoon" || parsed.mode === "paged") {
        return {
          mode: parsed.mode,
          direction: parsed.direction === "rtl" ? "rtl" : "ltr",
          fit: (FIT_VALUES as readonly string[]).includes(parsed.fit ?? "") ? (parsed.fit as ReaderSettings["fit"]) : "screen",
        };
      }
    }
  } catch {
    /* first read ever, or a stale entry */
  }
  return { mode: "webtoon", direction: "ltr", fit: "screen" };
}

/** One chapter's worth of images, with how far every visit got - the whole title's progress, so
 *  the chapter sheet can tick read chapters and the reader can resume the current one. */
interface ChapterData {
  chapter: MangaChapter | null;
  chapters: MangaChapter[];
  pages: MangaPage[];
  progress: ReadProgress | null;
  readChapterIds: Set<string>;
}

function chapterLabel(chapter: MangaChapter | null): string {
  return chapter?.title || `Chapter ${chapter?.number ?? ""}`.trim();
}

/** A saved position worth resuming at: mid-chapter, into the pages that exist. */
function resumePage(progress: ReadProgress | null, pageCount: number): number {
  if (!progress || progress.read || progress.page <= 0) return 0;
  return Math.min(progress.page - 1, Math.max(pageCount - 1, 0));
}

function ReaderRoute() {
  const { sourceId, mangaId, chapterId } = Route.useParams();
  return <ReaderPage key={chapterId} sourceId={sourceId} mangaId={mangaId} chapterId={chapterId} />;
}

function ReaderPage({ sourceId, mangaId, chapterId }: { sourceId: string; mangaId: string; chapterId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const [showChrome, setShowChrome] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isFullscreen, setFullscreen] = useState(() => typeof document !== "undefined" && !!document.fullscreenElement);
  // Where reading stands, whichever mode is on: the page state for paged, the settled scroll
  // position for webtoon. One source of truth for the chrome's counter, the progress bar and
  // the write made when the reader is left mid-chapter.
  const currentPageRef = useRef(0);
  const [currentPage, setCurrentPage] = useState(0);
  // Webtoon owns page-by-scroll; this is how its view hands the scrubber a way to move it.
  const scrollToPageRef = useRef<((index: number) => void) | null>(null);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }, []);

  const dataQuery = useQuery({
    queryKey: ["mangaReader", sourceId, mangaId, chapterId],
    queryFn: async (): Promise<ChapterData> => {
      // The chapter list and the whole title's progress come along (cached by react-query), so
      // chapter navigation and the chapter sheet never need their own request - and the reader
      // works offline as long as the pages themselves are on disk.
      const [chapters, pages, progressRows] = await Promise.all([
        hibiki.manga.chapters(sourceId, mangaId).catch(() => [] as MangaChapter[]),
        hibiki.manga.pages(sourceId, mangaId, chapterId),
        hibiki.manga.progress(sourceId, mangaId).catch(() => [] as ReadProgress[]),
      ]);
      return {
        chapter: chapters.find((chapter) => chapter.id === chapterId) ?? null,
        chapters,
        pages,
        progress: progressRows.find((row) => row.chapterId === chapterId) ?? null,
        readChapterIds: new Set(progressRows.filter((row) => row.read).map((row) => row.chapterId)),
      };
    },
    // Pages of a chapter just opened: fresh enough to trust within one visit.
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const pages = dataQuery.data?.pages ?? [];
  const chapters = dataQuery.data?.chapters ?? [];
  const chapterIndex = useMemo(() => chapters.findIndex((chapter) => chapter.id === chapterId), [chapters, chapterId]);
  // Chapters are oldest-first; "next" reads forward through the story.
  const nextChapter = chapterIndex >= 0 ? chapters[chapterIndex + 1] : undefined;
  const prevChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : undefined;
  const initialPage = resumePage(dataQuery.data?.progress ?? null, pages.length);

  // Progress: written as the page turns (paged) or the scroll settles (webtoon), and on leaving.
  const saveProgress = useCallback(
    (page: number, read: boolean) => {
      void hibiki.manga.saveProgress(sourceId, mangaId, chapterId, page, pages.length, read);
      void queryClient.invalidateQueries({ queryKey: ["mangaProgress", sourceId, mangaId] });
    },
    [sourceId, mangaId, chapterId, pages.length, queryClient],
  );

  const onNowReading = useCallback(
    (index: number, isEnd: boolean) => {
      currentPageRef.current = index;
      setCurrentPage(index);
      saveProgress(index + 1, isEnd);
    },
    [saveProgress],
  );

  // Leaving the reader mid-chapter keeps the page; reaching the end marks it read (the reader's
  // own act of finishing it, as the player does at 90% of an episode).
  useEffect(() => {
    return () => {
      const page = currentPageRef.current + 1;
      saveProgress(page, page >= pages.length);
    };
    // Deliberately snapshotting the ref + this render's length; deps would save on every turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goChapter = useCallback(
    (chapter: MangaChapter | undefined) => {
      if (!chapter) return;
      void queryClient.invalidateQueries({ queryKey: ["mangaProgress", sourceId, mangaId] });
      navigate({ to: "/read/$sourceId/$mangaId/$chapterId", params: { sourceId, mangaId, chapterId: chapter.id }, replace: true });
    },
    [navigate, queryClient, sourceId, mangaId],
  );

  // Turning past the last page finishes the chapter and moves on; before the first, the previous
  // chapter opens (the reader that came from ahead reads it backward from its end, like Mihon).
  const turnPage = useCallback(
    (delta: number) => {
      setPageIndex((current) => {
        // In RTL, "forward" is left: the tap zones flip with the direction, the destination does
        // not - and the pages themselves are never mirrored.
        const forward = settings.direction === "rtl" ? -delta : delta;
        const next = current + forward;
        if (next < 0) {
          goChapter(prevChapter);
          return current;
        }
        if (next >= pages.length) {
          saveProgress(pages.length, true);
          goChapter(nextChapter);
          return current;
        }
        onNowReading(next, next + 1 >= pages.length);
        return next;
      });
    },
    // Closures snapshot the chapters of this render; stable enough for taps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.direction, pages.length, nextChapter?.id, prevChapter?.id, goChapter, saveProgress, onNowReading],
  );

  const chromeFlash = useCallback((visible: boolean) => {
    setShowChrome(visible);
    if (chromeTimer.current) clearTimeout(chromeTimer.current);
    if (visible) {
      chromeTimer.current = setTimeout(() => setShowChrome(false), 3500);
    }
  }, []);

  // One key handler for both modes: arrows/space move a page (webtoon scrolls it), Escape
  // leaves, m flips the mode, f is fullscreen.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const move = (delta: number) => {
        if (settings.mode === "webtoon") {
          const next = Math.max(0, Math.min(pages.length - 1, currentPageRef.current + delta));
          scrollToPageRef.current?.(next);
        } else turnPage(delta);
      };
      if (event.key === "ArrowRight") move(settings.direction === "rtl" ? -1 : 1);
      else if (event.key === "ArrowLeft") move(settings.direction === "rtl" ? 1 : -1);
      else if (event.key === " " || event.key === "PageDown") {
        event.preventDefault();
        move(1);
      } else if (event.key === "PageUp") {
        event.preventDefault();
        move(-1);
      } else if (event.key === "Escape") navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } });
      else if (event.key.toLowerCase() === "m") setSettings((s) => ({ ...s, mode: s.mode === "webtoon" ? "paged" : "webtoon" }));
      else if (event.key.toLowerCase() === "f") toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turnPage, navigate, sourceId, mangaId, toggleFullscreen, settings.mode, settings.direction, pages.length]);

  const chapterTitle = chapterLabel(dataQuery.data?.chapter ?? null);
  const total = pages.length;
  const displayPage = Math.min(currentPage + 1, Math.max(total, 1));

  const goToPage = (index: number) => {
    const clamped = Math.max(0, Math.min(total - 1, index));
    if (settings.mode === "webtoon") {
      scrollToPageRef.current?.(clamped);
    } else {
      setPageIndex(clamped);
      onNowReading(clamped, clamped + 1 >= total);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-black" data-reader-root>
      {/* The pages themselves. Webtoon is one continuous scroll; paged fills the screen and turns. */}
      {dataQuery.isLoading ? (
        <div className="flex flex-1 items-center justify-center text-white/70">
          <Loader2 className="h-8 w-8 animate-spin" strokeWidth={1.5} />
        </div>
      ) : dataQuery.isError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <TriangleAlert className="h-10 w-10 text-amber-300" strokeWidth={1.5} />
          <p className="max-w-md text-sm leading-relaxed text-white/80">
            {(dataQuery.error as Error).message.includes("not downloaded")
              ? t("manga.reader.offlineHint")
              : t("manga.reader.loadFailed")}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => dataQuery.refetch()}
              className="flex items-center gap-2 rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/20"
            >
              <RotateCw className="h-4 w-4" strokeWidth={2} />
              {t("common.retry")}
            </button>
            <button
              type="button"
              onClick={() => navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } })}
              className="rounded-xl px-5 py-2.5 text-sm font-semibold text-white/70 transition-colors hover:bg-white/10 hover:text-white"
            >
              {t("manga.reader.backToTitle")}
            </button>
          </div>
        </div>
      ) : total === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-white/70">{t("manga.noChapters")}</div>
      ) : settings.mode === "webtoon" ? (
        <WebtoonView
          pages={pages}
          initialPage={initialPage}
          onNowReading={onNowReading}
          onTap={() => chromeFlash(!showChrome)}
          registerScrollTo={(fn) => {
            scrollToPageRef.current = fn;
          }}
          endOfChapter={
            nextChapter ? (
              <button
                type="button"
                onClick={() => {
                  saveProgress(total, true);
                  goChapter(nextChapter);
                }}
                className="flex items-center gap-2 rounded-xl bg-white/10 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-white/20"
              >
                {t("manga.reader.nextChapter")}
                <ChevronRight className="h-4 w-4" strokeWidth={2} />
              </button>
            ) : (
              <p className="text-sm font-semibold text-white/50">{t("manga.reader.noNext")}</p>
            )
          }
        />
      ) : (
        <PagedView
          pages={pages}
          pageIndex={pageIndex}
          direction={settings.direction}
          fit={settings.fit}
          initialPage={initialPage}
          onTurn={turnPage}
          onFlashChrome={() => chromeFlash(!showChrome)}
        />
      )}

      {/* Chrome: the bar at the top, the progress/pager at the bottom, both fading out. */}
      <AnimatePresence>
        {showChrome && total > 0 && (
          <>
            <motion.div
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ type: "spring", stiffness: 500, damping: 40 }}
              className="absolute inset-x-0 top-0 z-10 flex items-center gap-1 bg-gradient-to-b from-black/85 to-transparent px-3 pb-8 pt-3"
            >
              <button
                onClick={() => navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } })}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.backToTitle")}
              >
                <X className="h-5 w-5" strokeWidth={2} />
              </button>
              <button
                onClick={() => setChaptersOpen(true)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.chapterList")}
              >
                <List className="h-5 w-5" strokeWidth={2} />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-white">{chapterTitle}</p>
                <p className="truncate text-xs text-white/60">{t("manga.reader.ofPages", { page: displayPage, pages: total })}</p>
              </div>
              <button
                onClick={toggleFullscreen}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.fullscreen")}
              >
                {isFullscreen ? <Minimize className="h-5 w-5" strokeWidth={2} /> : <Maximize className="h-5 w-5" strokeWidth={2} />}
              </button>
              <button
                onClick={() => setSettingsOpen(true)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.settings")}
              >
                <Settings2 className="h-5 w-5" strokeWidth={2} />
              </button>
            </motion.div>
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={{ type: "spring", stiffness: 500, damping: 40 }}
              className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-3 bg-gradient-to-t from-black/85 to-transparent px-4 pb-4 pt-8"
            >
              <button
                onClick={() => goChapter(prevChapter)}
                disabled={!prevChapter}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:opacity-30"
                aria-label={t("manga.reader.prevChapter")}
              >
                <ChevronLeft className="h-5 w-5" strokeWidth={2} />
              </button>
              <input
                type="range"
                min={1}
                max={total}
                value={displayPage}
                onChange={(event) => goToPage(Number(event.target.value) - 1)}
                className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-white"
                aria-label={t("manga.reader.pageScrub")}
              />
              <span className="shrink-0 text-xs font-semibold tabular-nums text-white/70">
                {t("manga.reader.ofPages", { page: displayPage, pages: total })}
              </span>
              <button
                onClick={() => goChapter(nextChapter)}
                disabled={!nextChapter}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:opacity-30"
                aria-label={t("manga.reader.nextChapter")}
              >
                <ChevronRight className="h-5 w-5" strokeWidth={2} />
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <BottomSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title={t("manga.reader.settings")}>
        <div className="px-1 pb-2">
          <p className="mb-2 px-3 text-xs font-bold uppercase tracking-wider text-muted">{t("manga.reader.readingMode")}</p>
          <div className="grid grid-cols-2 gap-2">
            {(["webtoon", "paged"] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setSettings((s) => ({ ...s, mode }))}
                className={cn(
                  "rounded-xl border px-4 py-3 text-sm font-semibold transition-colors",
                  settings.mode === mode ? "border-accent bg-accent/10 text-accent-text" : "border-border bg-text/[.04] text-text/80 hover:bg-text/[.07]",
                )}
              >
                {mode === "webtoon" ? t("manga.reader.modeWebtoon") : t("manga.reader.modePaged")}
              </button>
            ))}
          </div>
          <p className="mb-2 mt-4 px-3 text-xs font-bold uppercase tracking-wider text-muted">{t("manga.reader.direction")}</p>
          <div className="grid grid-cols-2 gap-2">
            {(["ltr", "rtl"] as const).map((direction) => (
              <button
                key={direction}
                onClick={() => setSettings((s) => ({ ...s, direction }))}
                className={cn(
                  "rounded-xl border px-4 py-3 text-sm font-semibold transition-colors",
                  settings.direction === direction ? "border-accent bg-accent/10 text-accent-text" : "border-border bg-text/[.04] text-text/80 hover:bg-text/[.07]",
                )}
              >
                {direction === "ltr" ? t("manga.reader.directionLTR") : t("manga.reader.directionRTL")}
              </button>
            ))}
          </div>
          <p className="mb-2 mt-4 px-3 text-xs font-bold uppercase tracking-wider text-muted">{t("manga.reader.fitTitle")}</p>
          <div className="grid grid-cols-2 gap-2">
            {FIT_VALUES.map((fit) => (
              <button
                key={fit}
                onClick={() => setSettings((s) => ({ ...s, fit }))}
                className={cn(
                  "rounded-xl border px-4 py-3 text-sm font-semibold transition-colors",
                  settings.fit === fit ? "border-accent bg-accent/10 text-accent-text" : "border-border bg-text/[.04] text-text/80 hover:bg-text/[.07]",
                )}
              >
                {t(`manga.reader.fit${fit[0].toUpperCase()}${fit.slice(1)}`)}
              </button>
            ))}
          </div>
        </div>
      </BottomSheet>

      <BottomSheet open={chaptersOpen} onClose={() => setChaptersOpen(false)} title={t("manga.reader.chapterList")}>
        <ChapterSheetList
          chapters={chapters}
          currentId={chapterId}
          readChapterIds={dataQuery.data?.readChapterIds ?? new Set<string>()}
          onPick={(chapter) => {
            setChaptersOpen(false);
            goChapter(chapter);
          }}
        />
      </BottomSheet>
    </div>
  );
}

/** The chapter sheet's rows: the whole title's chapters, read ones ticked, opening on the
 *  chapter being read. Scrolled to the current chapter, not the top of a very long list. */
function ChapterSheetList({ chapters, currentId, readChapterIds, onPick }: {
  chapters: MangaChapter[];
  currentId: string;
  readChapterIds: Set<string>;
  onPick: (chapter: MangaChapter) => void;
}) {
  const { t } = useTranslation();
  const currentRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <div className="max-h-[60vh] overflow-y-auto px-1 pb-2">
      {chapters.map((chapter) => {
        const isCurrent = chapter.id === currentId;
        return (
          <button
            key={chapter.id}
            ref={isCurrent ? currentRef : undefined}
            onClick={() => onPick(chapter)}
            className={cn(
              "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors",
              isCurrent ? "bg-accent/10 text-accent-text" : "text-text/80 hover:bg-text/[.07]",
            )}
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center">
              {!isCurrent && readChapterIds.has(chapter.id) ? <Check className="h-4 w-4 text-muted" strokeWidth={2} /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{chapterLabel(chapter)}</span>
            {chapter.scanlator && <span className="max-w-[30%] shrink-0 truncate text-xs text-muted">{chapter.scanlator}</span>}
            {isCurrent && <span className="shrink-0 text-xs font-bold text-accent-text">{t("manga.reader.currentChapter")}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One webtoon page, released unless it is inside the loading window around the page currently
 * being read. Both native `loading="lazy"` (Chromium starts an image 1250-2500px before the
 * viewport) and a plain IntersectionObserver margin (the placeholder heights are small until
 * decoded, so pages streamed into the margin one after another - a cascade that ended with the
 * whole chapter decoded anyway, measured 666 MB for 50 pages) were measured to decode
 * everything at once. A window measured in pages does not depend on layout at all: the page
 * being read, one behind it (still settling out of the window is fine - it reloads from local
 * disk instantly, and network pages are the browser's own cache to re-fill) and a few ahead.
 *
 * A page outside the window keeps its wrapper (the chapter's length must not change as the
 * scroll moves - collapsing placeholders behind the reader would yank the position) but drops
 * the decoded image: an empty wrapper holds no bitmap. That is the release half of the memory
 * story: 50 pages scrolled through leave 50 empty wrappers, not 50 bitmaps.
 */
const WEBTOON_BEHIND = 1;
const WEBTOON_AHEAD = 3;

const passiveListener = { passive: true } as AddEventListenerOptions;

/** Whether page [index] belongs to the loading window centred on [current] - pure, so the
 *  window's shape is testable without a rendered scroll (see webtoonWindow.test.ts). */
export function pageInLoadingWindow(index: number, current: number): boolean {
  return index >= current - WEBTOON_BEHIND && index <= current + WEBTOON_AHEAD;
}

/** Webtoon: every page stacked, lazily loading, its scroll position deciding the current page. */
function WebtoonView({ pages, initialPage, onNowReading, onTap, registerScrollTo, endOfChapter }: {
  pages: MangaPage[];
  initialPage: number;
  onNowReading: (index: number, isEnd: boolean) => void;
  onTap: () => void;
  registerScrollTo: (fn: (index: number) => void) => void;
  endOfChapter: React.ReactNode;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  // Which page the window is centred on (see PageImage): the scroll handler below moves it,
  // throttled with the progress write it already shares a settle-timer with.
  const [windowIndex, setWindowIndex] = useState(0);
  // The chapter's page shape, learned from the first page that decodes (pages of one chapter
  // are near enough the same aspect) - reserved-height placeholders for the not-yet-loaded
  // ones, so the scroll geometry stops moving around as the window slides.
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const scrolledToInitial = useRef(false);

  const scrollToPage = useCallback((index: number) => {
    pageRefs.current[index]?.scrollIntoView({ block: "start", behavior: "smooth" });
    setWindowIndex(index);
  }, []);

  useEffect(() => {
    registerScrollTo(scrollToPage);
    return () => registerScrollTo(() => undefined);
  }, [registerScrollTo, scrollToPage]);

  // Which page is centered decides "where reading stands" - checked as the scroll settles, not
  // on every pixel, so the writes stay rare.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const mid = container.scrollTop + container.clientHeight * 0.4;
        let current = 0;
        pageRefs.current.forEach((node, index) => {
          if (node && node.offsetTop <= mid) current = index;
        });
        onNowReading(current, current + 1 >= pages.length);
        setWindowIndex(current);
      }, 250);
    };
    container.addEventListener("scroll", onScroll, passiveListener);
    return () => {
      container.removeEventListener("scroll", onScroll, passiveListener);
      if (timer) clearTimeout(timer);
    };
  }, [onNowReading, pages.length]);

  // Resuming where the last visit left off: the saved page's wrapper is scrolled into view once
  // the pages exist, and once more after the first decode firms up the reserved heights.
  useEffect(() => {
    if (scrolledToInitial.current || initialPage <= 0) return;
    const node = pageRefs.current[initialPage];
    if (!node) return;
    scrolledToInitial.current = true;
    node.scrollIntoView({ block: "start" });
    setWindowIndex(initialPage);
    const again = window.setTimeout(() => pageRefs.current[initialPage]?.scrollIntoView({ block: "start" }), 400);
    return () => window.clearTimeout(again);
  }, [initialPage, pages.length, aspectRatio]);

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto overscroll-contain" onClick={onTap}>
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center">
        {pages.map((page, index) => (
          <div
            key={`${page.index}-${index}`}
            ref={(node) => {
              pageRefs.current[index] = node;
            }}
            className="w-full"
          >
            <PageImage
              src={readerPageSrc(page.url)}
              alt={`Page ${index + 1}`}
              load={pageInLoadingWindow(index, windowIndex)}
              aspectRatio={aspectRatio}
              onFirstDecode={setAspectRatio}
            />
          </div>
        ))}
        {/* The end of the chapter: what's next, right where reading stopped. */}
        <div className="flex w-full flex-col items-center gap-3 px-6 py-10 text-white/50">
          <BookOpen className="h-5 w-5" strokeWidth={1.5} />
          <p className="text-sm font-semibold">{t("manga.reader.chapterEnd")}</p>
          {endOfChapter}
        </div>
      </div>
    </div>
  );
}

/** How a paged page fits the screen (Mihon's scale types, the web subset): contained, full
 *  width (taller than the screen scrolls within the page), full height, or the file's own
 *  pixels. The page itself is never mirrored - direction turns pages, it does not flip art. */
const FIT_CLASS: Record<ReaderSettings["fit"], string> = {
  screen: "max-h-full max-w-full object-contain",
  width: "w-auto min-w-full object-contain",
  height: "h-full object-contain",
  original: "object-none",
};

/** Paged: one page on screen, tap zones at either side (direction-aware), neighbors preloaded. */
function PagedView({ pages, pageIndex, direction, fit, initialPage, onTurn, onFlashChrome }: {
  pages: MangaPage[];
  pageIndex: number;
  direction: "ltr" | "rtl";
  fit: ReaderSettings["fit"];
  initialPage: number;
  onTurn: (delta: number) => void;
  onFlashChrome: () => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const page = pages[pageIndex];

  // Preload the pages around the current one, so a turn never waits on the network: a plain
  // Image() fetch runs the download; decode() (where offered) commits it to a bitmap.
  useEffect(() => {
    for (const offset of [-2, -1, 1, 2, 3]) {
      const index = pageIndex + offset;
      if (index >= 0 && index < pages.length) {
        const image = new Image();
        const decoded = image.decode?.();
        image.src = readerPageSrc(pages[index].url);
        if (decoded) void decoded.catch(() => undefined);
      }
    }
  }, [pageIndex, pages]);

  // Opened mid-chapter: start at the saved page, not the cover.
  useEffect(() => {
    if (started.current || initialPage <= 0 || initialPage >= pages.length) return;
    started.current = true;
    onTurn(initialPage - pageIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPage, pages.length]);

  // A taller-than-screen page (fit width / original) scrolls within itself; each turn resets.
  useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [pageIndex]);

  return (
    <div className="relative flex flex-1 overflow-hidden" onClick={onFlashChrome}>
      <div ref={scrollerRef} className="flex flex-1 items-center justify-center overflow-auto">
        {page && (
          <img
            key={page.url}
            src={readerPageSrc(page.url)}
            alt={`Page ${pageIndex + 1}`}
            className={cn("select-none", FIT_CLASS[fit])}
            decoding="async"
            draggable={false}
            onClick={(event) => {
              // Tap zones: the outer thirds turn, the middle toggles chrome. In RTL the zones flip:
              // the story's forward is to the left, as a manga reader expects.
              event.stopPropagation();
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              const x = event.clientX - rect.left;
              const zone = x < rect.width * 0.33 ? "left" : x > rect.width * 0.67 ? "right" : "middle";
              if (zone === "middle") {
                onFlashChrome();
                return;
              }
              const forward = zone === (direction === "rtl" ? "left" : "right");
              onTurn(forward ? 1 : -1);
            }}
          />
        )}
      </div>
      {/* Edge affordances: arrows pointing the way the story goes. */}
      <button
        onClick={(event) => {
          event.stopPropagation();
          onTurn(direction === "rtl" ? 1 : -1);
        }}
        className="absolute left-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/70 opacity-0 transition-opacity hover:opacity-100"
        aria-label="Previous page"
      >
        <ChevronLeft className="h-6 w-6" strokeWidth={2} />
      </button>
      <button
        onClick={(event) => {
          event.stopPropagation();
          onTurn(direction === "rtl" ? -1 : 1);
        }}
        className="absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/70 opacity-0 transition-opacity hover:opacity-100"
        aria-label="Next page"
      >
        <ChevronRight className="h-6 w-6" strokeWidth={2} />
      </button>
    </div>
  );
}

/** A reader page's <img> with the states a page can be in: reserved space while it loads, the
 *  image itself once decoded (its aspect ratio reported the first time, so the webtoon's
 *  placeholders stop moving), and - instead of a silent broken icon - a retry. `load` false
 *  means the bitmap is released (outside the webtoon window). */
function PageImage({ src, alt, load, aspectRatio, onFirstDecode, className }: {
  src: string;
  alt: string;
  load: boolean;
  aspectRatio: number | null;
  onFirstDecode?: (ratio: number) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => setError(false), [src, load, attempt]);
  const reserved = aspectRatio ? { aspectRatio: String(aspectRatio) } : { aspectRatio: "3/4" };
  return (
    <div className="relative w-full select-none">
      {error ? (
        <div className="flex w-full flex-col items-center justify-center gap-3 bg-white/[.03] text-white/60" style={reserved}>
          <TriangleAlert className="h-7 w-7 text-amber-300/80" strokeWidth={1.5} />
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setAttempt((n) => n + 1);
            }}
            className="flex items-center gap-2 rounded-lg bg-white/10 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/20"
          >
            <RotateCw className="h-3.5 w-3.5" strokeWidth={2} />
            {t("common.retry")}
          </button>
        </div>
      ) : load ? (
        <img
          key={`${src}-${attempt}`}
          src={src}
          alt={alt}
          className={cn("h-auto w-full", className)}
          style={reserved}
          decoding="async"
          draggable={false}
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth > 0) onFirstDecode?.(img.naturalWidth / img.naturalHeight);
          }}
          onError={() => setError(true)}
        />
      ) : (
        // Released: the wrapper keeps the chapter's shape with the reserved height, no bitmap.
        <div className="w-full" style={reserved} />
      )}
    </div>
  );
}
