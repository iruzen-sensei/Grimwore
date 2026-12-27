import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { ArrowDown01, ArrowDown10, ArrowLeft, BookOpen, Check, ChevronDown, Clock, Download, ExternalLink, LayoutGrid, List, Pause, Play, Trash2, TriangleAlert, X } from "lucide-react";
import { CloudflareCheckButton, useCloudflareText } from "@/components/CloudflareCheck";
import { DownloadButton } from "@/components/uibrik/DownloadButton";
import { hibiki } from "@/lib/hibiki";
import { findListedTitle } from "@/lib/listedTitles";
import { GenreChip } from "@/components/GenreChip";
import { SmoothImage } from "@/components/SmoothImage";
import { PosterImage } from "@/components/PosterImage";
import { cn } from "@/lib/cn";
import { isMobile } from "@/lib/mobile";
import { BottomSheet, SheetOption } from "@/components/BottomSheet";
import type { ChapterDownloadProgress, MangaChapter, ReadProgress } from "@shared/types";

/** How long the page reuses a title's own details instead of asking the source again. */
const TITLE_FRESH_MS = 6 * 60 * 60 * 1000;
/** Chapters change more often than a title's description. */
const CHAPTERS_FRESH_MS = 10 * 60 * 1000;
/** How long a finished/failed download state stays on the row before reverting. */
const DOWNLOAD_RESULT_DISPLAY_MS = 4000;

export const Route = createFileRoute("/manga/$sourceId/$mangaId")({
  component: MangaDetailPage,
});

/** The chapter "continue" points at: the first unread one, else the last read chapter's next. */
function resolveContinue(chapters: MangaChapter[], progressByChapter: Map<string, ReadProgress>): MangaChapter | null {
  // Chapters arrive oldest first; reading order is that order.
  for (const chapter of chapters) {
    const progress = progressByChapter.get(chapter.id);
    if (!progress || !progress.read) return chapter;
  }
  return chapters.length > 0 ? chapters[chapters.length - 1] : null;
}

function MangaDetailPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { sourceId, mangaId } = Route.useParams();
  const queryClient = useQueryClient();
  const [chaptersView, setChaptersView] = useState<"tiles" | "list">("list");
  const [chaptersNewestFirst, setChaptersNewestFirst] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [chaptersExpanded, setChaptersExpanded] = useState(false);

  // The title itself is an AnimeTitle - a manga and an anime differ in what their ids open, not
  // in name, poster, description or genres, and every cache and card in the app already works on
  // that shape (see shared/types.ts's manga section).
  const titleQuery = useQuery({
    queryKey: ["anime", sourceId, mangaId],
    queryFn: async () => {
      const title = await hibiki.sources.getById(sourceId, mangaId, { extras: false });
      if (title.posterUrl) return title;
      const listed = findListedTitle(
        queryClient.getQueryCache().getAll().map((entry) => entry.state.data),
        sourceId,
        mangaId,
      );
      return listed?.posterUrl ? { ...title, posterUrl: listed.posterUrl } : title;
    },
    staleTime: TITLE_FRESH_MS,
    gcTime: TITLE_FRESH_MS,
    placeholderData: () =>
      findListedTitle(
        queryClient.getQueryCache().getAll().map((entry) => entry.state.data),
        sourceId,
        mangaId,
      ),
  });
  const sourcesQuery = useQuery({ queryKey: ["sources"], queryFn: () => hibiki.sources.list() });
  const source = sourcesQuery.data?.find((candidate) => candidate.id === sourceId);

  const chaptersQuery = useQuery({
    queryKey: ["mangaChapters", sourceId, mangaId],
    queryFn: () => hibiki.manga.chapters(sourceId, mangaId),
    staleTime: CHAPTERS_FRESH_MS,
  });
  const progressQuery = useQuery({
    queryKey: ["mangaProgress", sourceId, mangaId],
    queryFn: () => hibiki.manga.progress(sourceId, mangaId),
  });
  const downloadedQuery = useQuery({
    queryKey: ["mangaDownloaded", sourceId, mangaId],
    queryFn: () => hibiki.manga.downloadedChapters(sourceId, mangaId),
  });

  const title = titleQuery.data;
  const chapters = useMemo(() => {
    const list = chaptersQuery.data ?? [];
    return chaptersNewestFirst ? [...list].reverse() : list;
  }, [chaptersQuery.data, chaptersNewestFirst]);
  const progressByChapter = useMemo(() => {
    const map = new Map<string, ReadProgress>();
    for (const row of progressQuery.data ?? []) map.set(row.chapterId, row);
    return map;
  }, [progressQuery.data]);
  // Only finished downloads: a chapter cut short by a rate limit stays without its badge, so its
  // row (and the batch sheet) still offers to download it - and resuming skips the pages on disk.
  const downloadedChapterIds = useMemo(
    () => new Set((downloadedQuery.data ?? []).filter((chapter) => chapter.complete).map((chapter) => chapter.chapterId)),
    [downloadedQuery.data],
  );

  // In-flight chapter downloads by chapter id, fed by the same progress stream the downloads
  // screen listens to. A terminal state lingers for a moment (DOWNLOAD_RESULT_DISPLAY_MS), then
  // the row goes back to its normal affordances.
  const [downloads, setDownloads] = useState<Record<string, ChapterDownloadProgress>>({});
  // The chapters header's one download control follows the whole batch: while any chapter is
  // waiting, running or paused it shows the average percent (a press cancels the batch - the
  // button says so), otherwise it is the way into the batch sheet.
  const batchChapters = useMemo(() => {
    const active = Object.values(downloads).filter((d) => d.status === "downloading" || d.status === "paused" || d.status === "queued");
    if (active.length === 0) return null;
    return {
      percent: active.reduce((sum, d) => sum + d.percent, 0) / active.length,
      chapterIds: active.map((d) => d.chapterId),
    };
  }, [downloads]);
  useEffect(() => {
    setDownloads({});
    // A chapter queued before this page opened has already emitted its "queued" event - this
    // mount would never hear it, so the one-shot active list seeds the rows too. Without this
    // the queue chip (which reads the same list) said "3 in queue" while their rows looked idle.
    void hibiki.manga.activeChapterDownloads().then((active) => {
      if (active.length > 0) setDownloads((current) => {
        const seeded = { ...current };
        for (const job of active) if (job.sourceId === sourceId && job.mangaId === mangaId && !seeded[job.chapterId]) seeded[job.chapterId] = job as ChapterDownloadProgress;
        return seeded;
      });
    }).catch(() => undefined);
    const timers: ReturnType<typeof setTimeout>[] = [];
    // The same event the downloads screen rides; manga rows are picked out by shape (a chapter
    // progress carries mangaId, an episode's carries animeId).
    const off = hibiki.downloads.onProgress((progress) => {
      const chapter = progress as unknown as ChapterDownloadProgress;
      if (!("mangaId" in chapter) || chapter.sourceId !== sourceId || chapter.mangaId !== mangaId) return;
      setDownloads((current) => ({ ...current, [chapter.chapterId]: chapter }));
      // The title-level count chip rides the one-shot active list, not the live tick: a chapter
      // that only waits in the queue emits once when it joins and never again until it starts.
      if (chapter.status !== "downloading") void queryClient.invalidateQueries({ queryKey: ["mangaActiveDownloads", sourceId, mangaId] });
      if (chapter.status === "done" || chapter.status === "error" || chapter.status === "cancelled") {
        timers.push(setTimeout(() => setDownloads((current) => {
          const next = { ...current };
          delete next[chapter.chapterId];
          return next;
        }), DOWNLOAD_RESULT_DISPLAY_MS));
        if (chapter.status === "done") void queryClient.invalidateQueries({ queryKey: ["mangaDownloaded", sourceId, mangaId] });
      }
    });
    return () => {
      off();
      timers.forEach(clearTimeout);
    };
  }, [sourceId, mangaId, queryClient]);

  const continueChapter = useMemo(
    () => resolveContinue(chaptersQuery.data ?? [], progressByChapter),
    [chaptersQuery.data, progressByChapter],
  );
  const unreadCount = useMemo(
    () => (chaptersQuery.data ?? []).filter((chapter) => !progressByChapter.get(chapter.id)?.read).length,
    [chaptersQuery.data, progressByChapter],
  );

  // What is running or queued right now, this manga only: the batch download's presence on the
  // title screen. Without it a queued batch is invisible from the top of the page - the rows it
  // will reach show nothing until each chapter's turn actually comes. Refreshed by the progress
  // listener above (on every state transition), plus once on mount for downloads this page
  // never saw begin.
  const activeQuery = useQuery({
    queryKey: ["mangaActiveDownloads", sourceId, mangaId],
    queryFn: () => hibiki.manga.activeChapterDownloads(),
  });
  const activeDownloads = useMemo(() => {
    const mine = (activeQuery.data ?? []).filter((job) => job.sourceId === sourceId && job.mangaId === mangaId);
    return {
      running: mine.filter((job) => job.status !== "queued").length,
      queued: mine.filter((job) => job.status === "queued").length,
    };
  }, [activeQuery.data, sourceId, mangaId]);

  const visibleChapters = useMemo(() => {
    const list = chapters.filter((chapter) => !unreadOnly || !progressByChapter.get(chapter.id)?.read);
    if (!isMobile || chaptersExpanded) return list;
    return list.slice(0, 24);
  }, [chapters, unreadOnly, progressByChapter, chaptersExpanded]);

  const invalidateProgress = () => {
    void queryClient.invalidateQueries({ queryKey: ["mangaProgress", sourceId, mangaId] });
    void queryClient.invalidateQueries({ queryKey: ["mangaContinueReading"] });
  };

  const titleText = title?.russianName || title?.englishName || title?.originalName || mangaId;
  const siteUrl: string | undefined = title?.pageUrl ?? source?.website ?? undefined;

  const downloadChapter = async (chapter: MangaChapter) => {
    await hibiki.manga.downloadChapter({
      sourceId, mangaId, chapterId: chapter.id,
      chapterNumber: chapter.number, chapterTitle: chapter.title || t("manga.chapter", { number: chapter.number }),
      mangaTitle: titleText,
    });
  };
  const removeDownload = async (chapter: MangaChapter) => {
    await hibiki.manga.removeChapter(sourceId, mangaId, chapter.id);
    void queryClient.invalidateQueries({ queryKey: ["mangaDownloaded", sourceId, mangaId] });
  };
  const markRead = async (chapter: MangaChapter, read: boolean) => {
    await hibiki.manga.setChapterRead(sourceId, mangaId, chapter.id, read);
    invalidateProgress();
  };

  // Batch downloads, the anime page's whole-season download as a manga's shape: chapters queue in
  // reading order (the source's own order, not the display sort), the core side runs a few at a
  // time, and what is already downloaded or queued is left out.
  const [downloadSheetOpen, setDownloadSheetOpen] = useState(false);
  const queueChapters = (targets: MangaChapter[]) => {
    setDownloadSheetOpen(false);
    for (const chapter of targets) void downloadChapter(chapter);
  };
  // Reading order, oldest first, whether the list is displayed that way or reversed.
  const orderedChapters = chaptersQuery.data ?? [];
  const batchTargets = {
    unread: orderedChapters.filter((chapter) => !progressByChapter.get(chapter.id)?.read && !downloadedChapterIds.has(chapter.id)),
    next: orderedChapters.filter((chapter) => !downloadedChapterIds.has(chapter.id)).slice(0, 10),
    all: orderedChapters.filter((chapter) => !downloadedChapterIds.has(chapter.id)),
  };

  return (
    <div className="min-h-screen bg-app-bg pb-16">
      {isMobile ? (
        <MobileChrome title={titleText} posterUrl={title?.posterUrl ?? null} siteUrl={siteUrl ?? null} onBack={() => void navigate({ to: "/catalog" })} />
      ) : (
        <div className="px-8 pt-6">
          <Link to="/catalog" className="inline-flex items-center gap-2 text-sm font-semibold text-muted transition-colors hover:text-text">
            <ArrowLeft className="h-4 w-4" strokeWidth={2} /> {t("common.back")}
          </Link>
        </div>
      )}

      {/* Hero: poster beside the facts, the same arrangement as an anime's title page. */}
      <div className={cn("mx-auto flex w-full max-w-6xl gap-7 px-8 pt-6 mobile:flex-col mobile:gap-5 mobile:px-4 mobile:pt-4")}>
        <button
          onClick={() => undefined}
          className="relative mx-auto aspect-[2/3] w-44 shrink-0 overflow-hidden rounded-2xl border border-text/10 bg-text/[.04] shadow-xl mobile:w-32"
          aria-hidden
          tabIndex={-1}
        >
          <PosterImage src={title?.posterUrl ?? undefined} alt={titleText} className="h-full w-full object-cover" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold leading-tight tracking-[-.02em] text-text mobile:text-xl">{titleText}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            {source && (
              <span className="rounded-full bg-text/[.06] px-2.5 py-1 text-xs font-semibold">
                {source.name}
              </span>
            )}
            {title?.status && (
              <span className="rounded-full bg-text/[.06] px-2.5 py-1 text-xs font-semibold">{t(`detail.status.${title.status}`)}</span>
            )}
            {unreadCount > 0 && (
              <span className="rounded-full bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent-text">{t("manga.newChapters", { count: unreadCount })}</span>
            )}
            {(activeDownloads.running > 0 || activeDownloads.queued > 0) && (
              <span className="rounded-full bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent-text">
                {activeDownloads.queued > 0
                  ? t("manga.downloadingChipQueued", { active: activeDownloads.running, queued: activeDownloads.queued })
                  : t("manga.downloadingChip", { active: activeDownloads.running })}
              </span>
            )}
            {siteUrl && (
              <a href={siteUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full bg-text/[.06] px-2.5 py-1 text-xs font-semibold transition-colors hover:bg-text/[.1]">
                <ExternalLink className="h-3 w-3" strokeWidth={2} /> {t("detail.openOnSite")}
              </a>
            )}
          </div>
          {continueChapter && (
            <Link
              to="/read/$sourceId/$mangaId/$chapterId"
              params={{ sourceId, mangaId, chapterId: continueChapter.id }}
              className="mt-4 inline-flex max-w-full min-w-0 items-center gap-2.5 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-fg shadow-lg transition-transform hover:scale-[1.02] active:scale-[.98]"
            >
              <BookOpen className="h-4 w-4" strokeWidth={2.25} />
              {progressByChapter.size > 0 ? t("manga.continueReading") : t("manga.startReading")}
              <span className="min-w-0 max-w-56 truncate opacity-80">· {continueChapter.title || t("manga.chapterShort", { number: continueChapter.number })}</span>
            </Link>
          )}
          {title?.description && (
            <p className="mt-4 line-clamp-4 max-w-2xl text-sm leading-relaxed text-text/80">{title.description}</p>
          )}
          {title?.genres && title.genres.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {title.genres.slice(0, 6).map((genre) => (
                <GenreChip key={genre} genre={genre} sourceId={sourceId} className="rounded-full bg-text/[.06] px-2.5 py-1 text-xs font-semibold text-text/75" />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Chapters */}
      <div className="mx-auto w-full max-w-6xl px-8 pt-10 mobile:px-4 mobile:pt-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
          <h2 className="text-xl font-bold tracking-[-.02em] text-text mobile:text-lg">{t("manga.chapters")}</h2>
          {/* Wraps onto a line of its own on a phone: download, unread and sort do not fit beside the title. */}
          <div className="flex flex-wrap items-center gap-2">
            <DownloadButton
              label={t("manga.download")}
              size="sm"
              className={chapters.length === 0 ? "pointer-events-none opacity-40" : undefined}
              phase={batchChapters ? "loading" : "idle"}
              progress={batchChapters ? batchChapters.percent / 100 : undefined}
              resetAfter={0}
              onDownload={() => setDownloadSheetOpen(true)}
              onCancel={() => { for (const id of batchChapters?.chapterIds ?? []) void hibiki.manga.cancelChapter(sourceId, mangaId, id).catch(() => undefined); }}
            />
            <button
              onClick={() => setUnreadOnly((value) => !value)}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors",
                unreadOnly ? "bg-accent/15 text-accent-text" : "bg-text/[.06] text-muted hover:bg-text/[.1] hover:text-text",
              )}
            >
              <BookOpen className="h-4 w-4" strokeWidth={2} />
              {unreadOnly ? t("manga.unreadFilter") : t("manga.allFilter")}
            </button>
            {!isMobile && (
              <div className="flex items-center gap-0.5 rounded-lg bg-text/[.06] p-0.5">
                {([["list", List], ["tiles", LayoutGrid]] as const).map(([view, Icon]) => (
                  <button
                    key={view}
                    onClick={() => setChaptersView(view)}
                    aria-label={t(`detail.episodesView.${view}`)}
                    className={cn("flex h-8 w-9 items-center justify-center rounded-md transition-colors", chaptersView === view ? "bg-text/[.12] text-text" : "text-muted hover:text-text")}
                  >
                    <Icon className="h-4 w-4" strokeWidth={2} />
                  </button>
                ))}
              </div>
            )}
            {chapters.length > 1 && (
              <button
                onClick={() => setChaptersNewestFirst(!chaptersNewestFirst)}
                className="flex items-center gap-2 rounded-lg bg-text/[.06] px-3.5 py-2 text-sm font-semibold text-muted transition-colors hover:bg-text/[.1] hover:text-text"
              >
                {chaptersNewestFirst ? <ArrowDown10 className="h-4 w-4" strokeWidth={2} /> : <ArrowDown01 className="h-4 w-4" strokeWidth={2} />}
                {chaptersNewestFirst ? t("manga.sortNewest") : t("manga.sortOldest")}
              </button>
            )}
          </div>
        </div>

        {chaptersQuery.isLoading && <div className="text-sm text-muted">{t("detail.loadingEpisodes")}</div>}
        {chaptersQuery.isError && <ErrorBanner message={(chaptersQuery.error as Error).message} />}
        {chapters.length === 0 && !chaptersQuery.isLoading && !chaptersQuery.isError && (
          <div className="text-sm text-muted">{t("manga.noChapters")}</div>
        )}

        <div className={cn("grid gap-2.5 mobile:gap-2", chaptersView === "tiles" ? "grid-cols-[repeat(auto-fill,minmax(112px,1fr))] mobile:grid-cols-[repeat(auto-fill,minmax(72px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(300px,1fr))]")}>
          {visibleChapters.map((chapter) => (
            <ChapterChip
              key={chapter.id}
              sourceId={sourceId}
              mangaId={mangaId}
              chapter={chapter}
              isNext={continueChapter?.id === chapter.id}
              view={isMobile ? "list" : chaptersView}
              progress={progressByChapter.get(chapter.id)}
              download={downloads[chapter.id]}
              isDownloaded={downloadedChapterIds.has(chapter.id)}
              onDownload={() => void downloadChapter(chapter)}
              onRemoveDownload={() => void removeDownload(chapter)}
              onCancelDownload={() => void hibiki.manga.cancelChapter(sourceId, mangaId, chapter.id)}
              onMarkRead={() => void markRead(chapter, true)}
              onMarkUnread={() => void markRead(chapter, false)}
            />
          ))}
        </div>
        {isMobile && visibleChapters.length < chapters.length && (
          <button
            onClick={() => setChaptersExpanded(true)}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl border border-text/15 bg-text/[.06] py-2.5 text-[13px] font-semibold text-text/85 active:bg-text/[.1]"
          >
            {t("detail.relatedShowMore", { count: chapters.length - visibleChapters.length })}
            <ChevronDown className="h-4 w-4" strokeWidth={2.25} />
          </button>
        )}
      </div>

      {/* The batch download sheet: what the anime page's whole-season download is for a manga. */}
      <BottomSheet open={downloadSheetOpen} onClose={() => setDownloadSheetOpen(false)} title={t("manga.download")}>
        {batchTargets.unread.length > 0 && (
          <SheetOption
            icon={<BookOpen className="h-4 w-4 text-muted" strokeWidth={2} />}
            label={t("manga.downloadUnread", { count: batchTargets.unread.length })}
            onClick={() => queueChapters(batchTargets.unread)}
          />
        )}
        {batchTargets.next.length > 0 && (
          <SheetOption
            icon={<ArrowDown01 className="h-4 w-4 text-muted" strokeWidth={2} />}
            label={t("manga.downloadNext", { count: batchTargets.next.length })}
            onClick={() => queueChapters(batchTargets.next)}
          />
        )}
        {batchTargets.all.length > 0 && (
          <SheetOption
            icon={<Download className="h-4 w-4 text-muted" strokeWidth={2} />}
            label={t("manga.downloadAll", { count: batchTargets.all.length })}
            onClick={() => queueChapters(batchTargets.all)}
          />
        )}
        {batchTargets.all.length === 0 && (
          <p className="px-4 py-3 text-center text-sm text-muted">{t("manga.allDownloaded")}</p>
        )}
      </BottomSheet>
    </div>
  );
}

/** What became of a chapter, in words: the row's one short status line, most telling first. */
function statusLine(
  t: (key: string, options?: Record<string, unknown>) => string,
  read: boolean,
  inProgress: boolean,
  progress: ReadProgress | undefined,
  isNext: boolean,
  isDownloaded: boolean,
  dateText: string | null,
  scanlator: string | null | undefined,
): string {
  if (read) return t("manga.read");
  if (inProgress && progress) return t("manga.readProgress", { page: progress.page, pages: progress.pages });
  if (isNext) return t("detail.episodeStatus.next");
  if (isDownloaded) return t("manga.downloaded");
  if (dateText) return dateText;
  if (scanlator) return t("manga.scanlator", { scanlator });
  return "";
}

/** One chapter in the grid - the reading counterpart of the anime page's EpisodeChip: read
 * state, current page, download state, and a context menu with the explicit acts. */
function ChapterChip({
  sourceId,
  mangaId,
  chapter,
  isNext,
  view,
  progress,
  download,
  isDownloaded,
  onDownload,
  onRemoveDownload,
  onCancelDownload,
  onMarkRead,
  onMarkUnread,
}: {
  sourceId: string;
  mangaId: string;
  chapter: MangaChapter;
  isNext: boolean;
  view: "tiles" | "list";
  progress?: ReadProgress;
  download?: ChapterDownloadProgress;
  isDownloaded: boolean;
  onDownload: () => void;
  onRemoveDownload: () => void;
  onCancelDownload: () => void;
  onMarkRead: () => void;
  onMarkUnread: () => void;
}) {
  const { t } = useTranslation();
  const isMobileView = isMobile;
  const [sheetOpen, setSheetOpen] = useState(false);
  const read = progress?.read ?? false;
  const inProgress = !read && progress && progress.page > 0;
  const downloading = download?.status === "downloading";
  const paused = download?.status === "paused";
  // Waiting for its turn in the batch queue: alive but idle, the episode rows' little clock.
  const queued = download?.status === "queued";
  const downloadPercent = download?.percent ?? 0;

  const label = chapter.title || t("manga.chapter", { number: chapter.number });
  // The number the chapter is known by: its own when the title repeats it, else both.
  const showsNumber = !chapter.title || chapter.title.trim() !== chapter.number;
  const dateText = chapter.dateUploadedMs ? new Date(chapter.dateUploadedMs).toLocaleDateString() : null;

  const onTogglePause = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (downloading) void hibiki.manga.pauseChapter(sourceId, mangaId, chapter.id);
    else void hibiki.manga.resumeChapter({ sourceId, mangaId, chapterId: chapter.id, chapterNumber: chapter.number, chapterTitle: chapter.title, mangaTitle: label });
  };

  const menuItems = (
    <>
      {read ? (
        <SheetOption icon={<BookOpen className="h-4 w-4 text-muted" strokeWidth={2} />} label={t("manga.markUnread")} onClick={onMarkUnread} />
      ) : (
        <SheetOption icon={<Check className="h-4 w-4 text-muted" strokeWidth={2} />} label={t("manga.markRead")} onClick={onMarkRead} />
      )}
      {isDownloaded ? (
        <SheetOption icon={<Trash2 className="h-4 w-4" strokeWidth={2} />} label={t("manga.deleteDownload")} danger onClick={onRemoveDownload} />
      ) : (
        !downloading && !paused && !queued && <SheetOption icon={<Download className="h-4 w-4 text-muted" strokeWidth={2} />} label={t("manga.downloadChapter")} onClick={onDownload} />
      )}
      {(downloading || paused || queued) && (
        <SheetOption icon={<X className="h-4 w-4" strokeWidth={2} />} label={t("manga.cancelDownload")} danger onClick={onCancelDownload} />
      )}
    </>
  );

  const card = (
    <div
      className={cn(
        "group relative flex overflow-hidden rounded-xl border transition-colors",
        view === "tiles" ? "h-[76px] flex-col items-center justify-center px-2 text-center" : "h-[62px] items-center gap-3.5 px-3.5",
        isNext ? "border-accent/70 bg-accent/[.09]" : read ? "border-border bg-text/[.02] opacity-60 hover:opacity-100" : "border-border bg-text/[.04] hover:border-accent/40 hover:bg-text/[.07]",
      )}
    >
      {/* The row is a plain container with the link spread over it as an overlay, so the
          pause button sits beside the link instead of inside it (and the link inside the
          phone's row button). On the phone the overlay opens the chapter's sheet, exactly
          as the wrapper button it replaces did. */}
      <Link
        to="/read/$sourceId/$mangaId/$chapterId"
        params={{ sourceId, mangaId, chapterId: chapter.id }}
        onClick={isMobileView ? (event) => { event.preventDefault(); setSheetOpen(true); } : undefined}
        aria-label={label}
        className="absolute inset-0 z-0 rounded-xl"
      />
      {view === "list" && (
        <span className={cn("pointer-events-none flex h-10 w-14 shrink-0 flex-col items-center justify-center rounded-xl text-base font-bold tabular-nums transition-colors", isNext || inProgress ? "bg-accent/20 text-accent-text" : "bg-text/[.07] text-text/80 group-hover:bg-accent/15 group-hover:text-accent-text")}>
          {showsNumber ? chapter.number : <BookOpen className="h-4 w-4" strokeWidth={2} />}
        </span>
      )}
      <span className="pointer-events-none flex min-w-0 flex-1 flex-col text-left">
        <span className={cn("line-clamp-1 select-text text-sm font-semibold", read ? "text-text/60" : "text-text/90")}>{label}</span>
        <span className="mt-0.5 line-clamp-1 text-[11px] text-muted">{statusLine(t, read, !!inProgress, progress, isNext, isDownloaded, dateText, chapter.scanlator)}</span>
      </span>
      <span className="relative z-10 flex shrink-0 items-center gap-1.5">
        {isDownloaded && !downloading && !paused && !queued && (
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/15 text-accent-text" title={t("manga.downloaded")}>
            <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
          </span>
        )}
        {queued && <Clock className="h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={2.25} aria-label={t("manga.queuedChapter")} />}
        {(downloading || paused) && (
          <button onClick={onTogglePause} className="pointer-events-auto relative flex h-7 w-7 items-center justify-center" title={downloading ? t("downloads.pause") : t("downloads.resume")} aria-label={downloading ? t("downloads.pause") : t("downloads.resume")}>
            {paused ? <Play className="h-4 w-4 fill-current" strokeWidth={0} /> : <Pause className="h-4 w-4" strokeWidth={2} />}
            {(downloading || paused) && (
              <svg className="absolute inset-0 -rotate-90" viewBox="0 0 28 28">
                <circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-text/10" />
                <circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${(downloadPercent / 100) * 75.4} 75.4`} className="text-accent transition-[stroke-dasharray] duration-300" />
              </svg>
            )}
          </button>
        )}
      </span>
    </div>
  );

  if (isMobileView) {
    return (
      <>
        {card}
        <BottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label}>
          <Link
            to="/read/$sourceId/$mangaId/$chapterId"
            params={{ sourceId, mangaId, chapterId: chapter.id }}
            className="flex items-center gap-3 rounded-xl bg-accent px-4 py-3 text-sm font-bold text-accent-fg"
            onClick={() => setSheetOpen(false)}
          >
            <BookOpen className="h-4 w-4" strokeWidth={2.25} /> {t("manga.readChapter")}
          </Link>
          {menuItems}
        </BottomSheet>
      </>
    );
  }

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{card}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-50 min-w-48 overflow-hidden rounded-xl border border-border bg-app-bg p-1 shadow-xl">
          <ContextMenu.Item asChild>
            <Link
              to="/read/$sourceId/$mangaId/$chapterId"
              params={{ sourceId, mangaId, chapterId: chapter.id }}
              className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-text outline-none data-[highlighted]:bg-text/[.07]"
            >
              <BookOpen className="h-4 w-4 text-muted" strokeWidth={2} /> {t("manga.readChapter")}
            </Link>
          </ContextMenu.Item>
          {read ? (
            <ContextMenu.Item onSelect={onMarkUnread} className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-text outline-none data-[highlighted]:bg-text/[.07]">
              <BookOpen className="h-4 w-4 text-muted" strokeWidth={2} /> {t("manga.markUnread")}
            </ContextMenu.Item>
          ) : (
            <ContextMenu.Item onSelect={onMarkRead} className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-text outline-none data-[highlighted]:bg-text/[.07]">
              <Check className="h-4 w-4 text-muted" strokeWidth={2} /> {t("manga.markRead")}
            </ContextMenu.Item>
          )}
          {isDownloaded ? (
            <ContextMenu.Item onSelect={onRemoveDownload} className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-rose-500 outline-none data-[highlighted]:bg-rose-500/10">
              <Trash2 className="h-4 w-4" strokeWidth={2} /> {t("manga.deleteDownload")}
            </ContextMenu.Item>
          ) : (
            !downloading && !paused && (
              <ContextMenu.Item onSelect={onDownload} className="flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-text outline-none data-[highlighted]:bg-text/[.07]">
                <Download className="h-4 w-4 text-muted" strokeWidth={2} /> {t("manga.downloadChapter")}
              </ContextMenu.Item>
            )
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** The mobile top bar: back, the title, and the site link - the anime page's own chrome,
 * adapted (no bell: manga sources don't announce new chapters through it yet). */
function MobileChrome({ title, posterUrl, siteUrl, onBack }: { title: string; posterUrl: string | null; siteUrl: string | null; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="sticky top-0 z-30 px-2 pb-2 pt-3 liquid-glass">
      <div className="flex items-center gap-1">
        <button onClick={onBack} className="flex h-9 w-9 items-center justify-center rounded-full active:bg-text/10" aria-label="Back">
          <ArrowLeft className="h-5 w-5" strokeWidth={2} />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {posterUrl && <SmoothImage src={posterUrl} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />}
          <span className="truncate text-[15px] font-bold text-text">{title}</span>
        </div>
        {siteUrl && (
          <a href={siteUrl} target="_blank" rel="noreferrer" className="flex h-9 w-9 items-center justify-center rounded-full active:bg-text/10" aria-label={t("detail.openOnSite")}>
            <ExternalLink className="h-[18px] w-[18px]" strokeWidth={2} />
          </a>
        )}
      </div>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  const { t } = useTranslation();
  const cloudflare = useCloudflareText(message);
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-rose-400/30 bg-rose-400/10 p-4 text-sm text-rose-700 dark:border-rose-400/20 dark:bg-rose-400/5 dark:text-rose-200">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
      <div className="min-w-0">
        <p>{cloudflare ?? t("common.loadFailed", { message })}</p>
        <CloudflareCheckButton error={message} className="mt-2 font-semibold text-rose-800 underline underline-offset-2 hover:text-rose-950 dark:text-rose-100 dark:hover:text-white" />
      </div>
    </div>
  );
}
