import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { BookOpen, ChevronLeft, ChevronRight, Loader2, Settings2, TriangleAlert, X } from "lucide-react";
import { hibiki, downloadFileUrl } from "@/lib/hibiki";
import { cn } from "@/lib/cn";
import { BottomSheet } from "@/components/BottomSheet";
import { SmoothImage } from "@/components/SmoothImage";
import type { MangaChapter, MangaPage, ReadProgress } from "@shared/types";

export const Route = createFileRoute("/read/$sourceId/$mangaId/$chapterId")({
  component: ReaderRoute,
});

/** Reading settings persist per person, not per session - the same place the app keeps its
 * player preferences (see stores/playerSelectionStore for the pattern). */
interface ReaderSettings {
  mode: "webtoon" | "paged";
  direction: "ltr" | "rtl";
}

const SETTINGS_KEY = "hibiki-reader-settings";

function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
      if (parsed.mode === "webtoon" || parsed.mode === "paged") {
        return { mode: parsed.mode, direction: parsed.direction === "rtl" ? "rtl" : "ltr" };
      }
    }
  } catch {
    /* first read ever, or a stale entry */
  }
  return { mode: "webtoon", direction: "ltr" };
}

/** One chapter's worth of images, with how far the previous visit got. */
interface ChapterData {
  chapter: MangaChapter | null;
  chapters: MangaChapter[];
  pages: MangaPage[];
  progress: ReadProgress | null;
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
  const [pageIndex, setPageIndex] = useState(0);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  const dataQuery = useQuery({
    queryKey: ["mangaReader", sourceId, mangaId, chapterId],
    queryFn: async (): Promise<ChapterData> => {
      // The chapter list comes along (cached by react-query), so next/previous never needs its
      // own request - and the reader works offline as long as the pages themselves are on disk.
      const [chapters, pages, progressRows] = await Promise.all([
        hibiki.manga.chapters(sourceId, mangaId).catch(() => [] as MangaChapter[]),
        hibiki.manga.pages(sourceId, mangaId, chapterId),
        hibiki.manga.progress(sourceId, mangaId),
      ]);
      return {
        chapter: chapters.find((chapter) => chapter.id === chapterId) ?? null,
        chapters,
        pages,
        progress: progressRows.find((row) => row.chapterId === chapterId) ?? null,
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

  // Resume where the last visit left off.
  useEffect(() => {
    const saved = dataQuery.data?.progress;
    if (saved && !saved.read && saved.page > 0 && pages.length > 0 && saved.page < pages.length) {
      setPageIndex(saved.page - 1);
    }
  }, [dataQuery.data?.progress, pages.length]);

  // Progress: written as the page turns (paged) or the scroll settles (webtoon), and on leaving.
  const saveProgress = useCallback(
    (page: number, read: boolean) => {
      void hibiki.manga.saveProgress(sourceId, mangaId, chapterId, page, pages.length, read);
      void queryClient.invalidateQueries({ queryKey: ["mangaProgress", sourceId, mangaId] });
    },
    [sourceId, mangaId, chapterId, pages.length, queryClient],
  );

  // Leaving the reader mid-chapter keeps the page; reaching the end marks it read (the reader's
  // own act of finishing it, as the player does at 90% of an episode).
  useEffect(() => {
    return () => {
      const page = pageIndex + 1;
      saveProgress(page, page >= pages.length);
    };
    // Deliberately snapshotting the values on unmount; the deps would save on every turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goChapter = (chapter: MangaChapter | undefined) => {
    if (!chapter) return;
    void queryClient.invalidateQueries({ queryKey: ["mangaProgress", sourceId, mangaId] });
    navigate({ to: "/read/$sourceId/$mangaId/$chapterId", params: { sourceId, mangaId, chapterId: chapter.id }, replace: true });
  };

  const turnPage = useCallback(
    (delta: number) => {
      setPageIndex((current) => {
        // In RTL, "forward" is left: the tap zones flip with the direction, the destination does not.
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
        return next;
      });
    },
    // goChapter/saveProgress close over chapters/pages of this render; stable enough for taps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.direction, pages.length, nextChapter?.id, prevChapter?.id],
  );

  const chromeFlash = useCallback((visible: boolean) => {
    setShowChrome(visible);
    if (chromeTimer.current) clearTimeout(chromeTimer.current);
    if (visible) {
      chromeTimer.current = setTimeout(() => setShowChrome(false), 3500);
    }
  }, []);

  // Keyboard: arrows/space turn pages, Escape leaves.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") turnPage(1);
      else if (event.key === "ArrowLeft") turnPage(-1);
      else if (event.key === " " || event.key === "PageDown") {
        event.preventDefault();
        turnPage(1);
      } else if (event.key === "PageUp") {
        event.preventDefault();
        turnPage(-1);
      } else if (event.key === "Escape") navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } });
      else if (event.key.toLowerCase() === "m") setSettings((s) => ({ ...s, mode: s.mode === "webtoon" ? "paged" : "webtoon" }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turnPage, navigate, sourceId, mangaId]);

  const chapterTitle = dataQuery.data?.chapter?.title || t("manga.chapter", { number: dataQuery.data?.chapter?.number ?? "" });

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
          <Link
            to="/manga/$sourceId/$mangaId"
            params={{ sourceId, mangaId }}
            className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/20"
          >
            {t("manga.reader.backToTitle")}
          </Link>
        </div>
      ) : pages.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-white/70">{t("manga.noChapters")}</div>
      ) : settings.mode === "webtoon" ? (
        <WebtoonView
          sourceId={sourceId}
          pages={pages}
          onVisiblePage={(index) => saveProgress(index + 1, index + 1 >= pages.length)}
          onTap={() => chromeFlash(!showChrome)}
        />
      ) : (
        <PagedView
          sourceId={sourceId}
          pages={pages}
          pageIndex={pageIndex}
          direction={settings.direction}
          onTurn={turnPage}
          onFlashChrome={() => chromeFlash(!showChrome)}
        />
      )}

      {/* Chrome: the bar at the top, the progress/pager at the bottom, both fading out. */}
      <AnimatePresence>
        {showChrome && (
          <>
            <motion.div
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ type: "spring", stiffness: 500, damping: 40 }}
              className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 bg-gradient-to-b from-black/85 to-transparent px-3 pb-8 pt-3"
            >
              <button
                onClick={() => navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } })}
                className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.backToTitle")}
              >
                <X className="h-5 w-5" strokeWidth={2} />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-white">{chapterTitle}</p>
                <p className="truncate text-xs text-white/60">{t("manga.reader.ofPages", { page: settings.mode === "paged" ? pageIndex + 1 : 1, pages: pages.length })}</p>
              </div>
              <button
                onClick={() => setSettingsOpen(true)}
                className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15"
                aria-label={t("manga.reader.settings")}
              >
                <Settings2 className="h-5 w-5" strokeWidth={2} />
              </button>
            </motion.div>
            {settings.mode === "paged" && (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 12 }}
                transition={{ type: "spring", stiffness: 500, damping: 40 }}
                className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-3 bg-gradient-to-t from-black/85 to-transparent px-4 pb-4 pt-8"
              >
                <button
                  onClick={() => turnPage(-1)}
                  disabled={!prevChapter && pageIndex === 0}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:opacity-30"
                  aria-label={t("manga.reader.prevChapter")}
                >
                  <ChevronLeft className="h-5 w-5" strokeWidth={2} />
                </button>
                <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-white transition-[width] duration-300"
                    style={{ width: `${((pageIndex + 1) / pages.length) * 100}%` }}
                  />
                </div>
                <span className="shrink-0 text-xs font-semibold tabular-nums text-white/70">
                  {t("manga.reader.ofPages", { page: pageIndex + 1, pages: pages.length })}
                </span>
                <button
                  onClick={() => turnPage(1)}
                  disabled={!nextChapter && pageIndex === pages.length - 1}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:opacity-30"
                  aria-label={t("manga.reader.nextChapter")}
                >
                  <ChevronRight className="h-5 w-5" strokeWidth={2} />
                </button>
              </motion.div>
            )}
          </>
        )}
      </AnimatePresence>

      <BottomSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title={t("manga.reader.settings")}>
        <div className="px-1 pb-2">
          <p className="mb-2 px-3 text-xs font-bold uppercase tracking-wider text-muted">{t("manga.reader.modeWebtoon")} / {t("manga.reader.modePaged")}</p>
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
          <p className="mb-2 mt-4 px-3 text-xs font-bold uppercase tracking-wider text-muted">{t("manga.reader.directionLTR")}</p>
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
        </div>
      </BottomSheet>
    </div>
  );
}

/** A page's image, whichever form its url is: a proxied http url from the source, or a file
 * path into the downloads folder (converted exactly like a downloaded episode's video). */
function pageSrc(sourceId: string, url: string): string {
  // Downloaded pages are absolute paths (the core listed them from disk); everything else is
  // already a loadable url (the APK host proxied it with the source's headers).
  if (/^https?:\/\//.test(url) || url.startsWith("data:") || url.startsWith("blob:")) return url;
  void sourceId;
  return downloadFileUrl(url);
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
 * the decoded image: an empty <img> with no src holds no bitmap. That is the release half of
 * the memory story: 50 pages scrolled through leave 50 empty wrappers, not 50 bitmaps.
 */
const WEBTOON_BEHIND = 1;
const WEBTOON_AHEAD = 3;

/** Whether page [index] belongs to the loading window centred on [current] - pure, so the
 *  window's shape is testable without a rendered scroll (see webtoonWindow.test.ts). */
export function pageInLoadingWindow(index: number, current: number): boolean {
  return index >= current - WEBTOON_BEHIND && index <= current + WEBTOON_AHEAD;
}

function WindowedPage({ src, alt, inWindow, aspectRatio, onFirstDecode }: { src: string; alt: string; inWindow: boolean; aspectRatio: number | null; onFirstDecode: (ratio: number) => void }) {
  return (
    <div className="w-full">
      <SmoothImage
        src={inWindow ? src : undefined}
        alt={alt}
        className="h-auto w-full select-none"
        // The chapter's shape, learned from the first page that decoded: every page keeps its
        // row the height it will be once loaded, so the scroll geometry never moves as pages
        // enter and leave the window - the position yank of a growing document is exactly what
        // made the viewport-margin approach cascade. A page that has not been loaded yet shows
        // its reserved space instead.
        style={aspectRatio && !inWindow ? { aspectRatio: String(aspectRatio) } : undefined}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.naturalWidth > 0) onFirstDecode(img.naturalWidth / img.naturalHeight);
        }}
        draggable={false}
      />
    </div>
  );
}

/** Webtoon: every page stacked, lazily loading, its scroll position deciding the current page. */
function WebtoonView({ sourceId, pages, onVisiblePage, onTap }: { sourceId: string; pages: MangaPage[]; onVisiblePage: (index: number) => void; onTap: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  // Which page the window is centred on (see WindowedPage): the scroll handler below moves it,
  // throttled with the progress write it already shares a settle-timer with.
  const [windowIndex, setWindowIndex] = useState(0);
  // The chapter's page shape, learned from the first page that decodes (pages of one chapter
  // are near enough the same aspect) - reserved-height placeholders for the not-yet-loaded
  // ones, so the scroll geometry stops moving around as the window slides.
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);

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
        onVisiblePage(current);
        setWindowIndex(current);
      }, 250);
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (timer) clearTimeout(timer);
    };
  }, [onVisiblePage]);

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
            <WindowedPage
              src={pageSrc(sourceId, page.url)}
              alt={`Page ${index + 1}`}
              inWindow={pageInLoadingWindow(index, windowIndex)}
              aspectRatio={aspectRatio}
              onFirstDecode={setAspectRatio}
            />
          </div>
        ))}
        {/* The end of the chapter: what's next, right where reading stopped. */}
        <EndOfChapter />
      </div>
    </div>
  );
}

/** Paged: one page filling the screen, tap zones at either side (direction-aware). */
function PagedView({ sourceId, pages, pageIndex, direction, onTurn, onFlashChrome }: {
  sourceId: string;
  pages: MangaPage[];
  pageIndex: number;
  direction: "ltr" | "rtl";
  onTurn: (delta: number) => void;
  onFlashChrome: () => void;
}) {
  // Preload the pages around the current one, so a turn never waits on the network.
  useEffect(() => {
    for (const offset of [-2, -1, 1, 2, 3]) {
      const index = pageIndex + offset;
      if (index >= 0 && index < pages.length) {
        const image = new Image();
        image.src = pageSrc(sourceId, pages[index].url);
      }
    }
  }, [sourceId, pageIndex, pages]);

  const page = pages[pageIndex];
  return (
    <div className="relative flex flex-1 items-center justify-center overflow-hidden" onClick={onFlashChrome}>
      {page && (
        <img
          key={page.url}
          src={pageSrc(sourceId, page.url)}
          alt={`Page ${pageIndex + 1}`}
          className="max-h-full max-w-full select-none object-contain"
          draggable={false}
          onClick={(event) => {
            // Tap zones: the outer thirds turn, the middle toggles chrome. In RTL the zones flip:
            // the story's forward is to the left, as a manga reader expects.
            const rect = (event.target as HTMLElement).getBoundingClientRect();
            const x = event.clientX - rect.left;
            const zone = x < rect.width * 0.33 ? "left" : x > rect.width * 0.67 ? "right" : "middle";
            if (zone === "middle") {
              event.stopPropagation();
              onFlashChrome();
              return;
            }
            const forward = zone === (direction === "rtl" ? "left" : "right");
            onTurn(forward ? 1 : -1);
          }}
        />
      )}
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

/** The webtoon's tail: a quiet card saying the chapter is done. (The reader's own navigation
 * ended at the last page; the next chapter is one tap from the title page.) */
function EndOfChapter() {
  const { t } = useTranslation();
  return (
    <div className="flex w-full flex-col items-center gap-2 px-6 py-10 text-white/50">
      <BookOpen className="h-5 w-5" strokeWidth={1.5} />
      <p className="text-sm font-semibold">{t("manga.reader.chapterEnd")}</p>
    </div>
  );
}
