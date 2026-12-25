import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { isMobile } from "@/lib/mobile";
import { LibrarySegments } from "@/components/MobilePageHeader";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { BookOpen, History as HistoryIcon, X } from "lucide-react";
import { hibiki } from "@/lib/hibiki";
import { useWatchHistory } from "@/lib/continueWatching";
import { WatchFrameCard } from "@/components/WatchFrameCard";
import { SmoothImage } from "@/components/SmoothImage";
import type { AnimeTitle } from "@shared/types";
import type { ReadProgress } from "@shared/types";

// Rendered persistently from __root.tsx instead - see index.tsx for why.
// Deliberately generous - every episode with any saved progress at all, not just what fits the
// home page's "continue watching" row (12) - this page exists specifically to see everything.
const HISTORY_FETCH_LIMIT = 200;

function relativeDate(epochMs: number, t: TFunction, locale: string): string {
  const days = Math.floor((Date.now() - epochMs) / 86_400_000);
  if (days <= 0) return t("profile.today");
  if (days === 1) return t("profile.yesterday");
  if (days < 7) return t("profile.daysAgo", { count: days });
  return new Date(epochMs).toLocaleDateString(locale, { day: "numeric", month: "short" });
}

export function HistoryPage() {
  const { t, i18n } = useTranslation();
  const { entries, loading } = useWatchHistory(HISTORY_FETCH_LIMIT);
  // Same ["sources"] query the home page uses for its own source badges - a cache hit here, and
  // the map shape WatchFrameCard expects.
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => hibiki.sources.list() });
  const sourceById = useMemo(() => new Map((sources.data ?? []).map((s) => [s.id, s])), [sources.data]);
  // Reading is history too: one entry per manga (its newest chapter row, the same shape the home
  // page's continue-reading row reads), removable in one act and a click away from resuming.
  const readingQuery = useQuery({ queryKey: ["mangaHistory", HISTORY_FETCH_LIMIT], queryFn: () => hibiki.manga.continueReading(HISTORY_FETCH_LIMIT), staleTime: 30_000 });
  const readingRows = readingQuery.data ?? [];
  const readingTitles = useQuery({
    queryKey: ["mangaHistoryTitles", readingRows.map((row) => `${row.sourceId}:${row.mangaId}`).join("|")],
    enabled: readingRows.length > 0,
    queryFn: () => hibiki.sources.cachedTitles(readingRows.map((row) => ({ sourceId: row.sourceId, animeId: row.mangaId }))),
    staleTime: 5 * 60_000,
  });
  const reading = useMemo(
    () =>
      readingRows
        .map((progress) => {
          const title = readingTitles.data?.[`${progress.sourceId}:${progress.mangaId}`]?.title ?? null;
          return title ? { title, progress } : null;
        })
        .filter((entry): entry is { title: AnimeTitle; progress: ReadProgress } => entry !== null),
    [readingRows, readingTitles.data],
  );

  return (
    <div className="min-h-full bg-app-bg px-8 py-8 pb-16 mobile:px-4 mobile:pb-6 mobile:pt-4">
      {isMobile ? <LibrarySegments active="/history" /> : <h1 className="mb-6 text-xl font-bold tracking-[-.02em] text-text">{t("history.title")}</h1>}
      {loading && reading.length === 0 ? null : entries.length === 0 && reading.length === 0 ? (
        <div className="flex min-h-[calc(100vh-220px)] items-center justify-center">
          <div className="max-w-sm text-center">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-text/[.06]">
              <HistoryIcon className="h-6 w-6 text-muted" strokeWidth={1.75} />
            </div>
            <p className="text-sm leading-6 text-muted">{t("history.empty")}</p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-4 xl:grid-cols-4 mobile:grid-cols-2 mobile:gap-3">
          {entries.map((entry) => {
            const { sourceId, titleId, episodeId } = entry.progress;
            return (
              <WatchFrameCard
                key={`${sourceId}:${titleId}:${episodeId}`}
                slot={entry}
                sourceById={sourceById}
                dateLabel={relativeDate(entry.progress.updatedAt, t, i18n.language)}
                showWatchedBadge
                showUnresolved
                // One episode's entry, not the title's whole progress: this page is a per-episode
                // feed, so deleting a row here shouldn't wipe every other episode of that title.
                remove={{ label: t("history.deleteEntry"), run: () => hibiki.progress.removeEpisode(sourceId, titleId, episodeId) }}
              />
            );
          })}
        </div>
      )}
      {reading.length > 0 && <ReadingHistory rows={reading} />}
    </div>
  );
}

/** The mangas being read, as the history page's second half: a poster that resumes the exact
 *  chapter (and page) where reading stopped, and one remove that clears the whole title's
 *  reading history - downloaded chapters are not touched. */
function ReadingHistory({ rows }: { rows: Array<{ title: AnimeTitle; progress: ReadProgress }> }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const remove = async (progress: ReadProgress) => {
    await hibiki.manga.removeMangaProgress(progress.sourceId, progress.mangaId);
    void queryClient.invalidateQueries({ queryKey: ["mangaHistory"] });
    void queryClient.invalidateQueries({ queryKey: ["mangaContinueReading"] });
  };
  return (
    <section className="mt-10">
      <h2 className="mb-4 flex items-center gap-2 text-xl font-bold tracking-[-.02em] text-text">
        <BookOpen className="h-5 w-5 text-muted" strokeWidth={1.75} />
        {t("manga.continueReading")}
      </h2>
      <div className="grid grid-cols-3 gap-4 xl:grid-cols-4 mobile:grid-cols-2 mobile:gap-3">
        {rows.map(({ title, progress }) => (
          <div key={`${progress.sourceId}:${progress.mangaId}`} className="group relative">
            <Link
              to="/read/$sourceId/$mangaId/$chapterId"
              params={{ sourceId: progress.sourceId, mangaId: progress.mangaId, chapterId: progress.chapterId }}
              className="block overflow-hidden rounded-xl ring-1 ring-border transition-transform hover:scale-[1.02]"
            >
              {title.posterUrl ? (
                <SmoothImage src={title.posterUrl} className="aspect-[2/3] w-full object-cover" alt={title.russianName ?? title.englishName ?? title.originalName ?? ""} />
              ) : (
                <div className="flex aspect-[2/3] w-full items-center justify-center bg-text/[.06]"><BookOpen className="h-8 w-8 text-muted" strokeWidth={1.5} /></div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-3 pt-8">
                <p className="line-clamp-1 text-sm font-semibold text-white">{title.russianName ?? title.englishName ?? title.originalName}</p>
                <p className="mt-0.5 line-clamp-1 text-xs text-white/70">{t("manga.readProgress", { page: progress.page || 1, pages: progress.pages || 1 })}</p>
              </div>
            </Link>
            <button
              onClick={() => void remove(progress)}
              className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 backdrop-blur transition-opacity hover:bg-black/80 group-hover:opacity-100 focus-visible:opacity-100"
              aria-label={t("history.deleteEntry")}
              title={t("history.deleteEntry")}
            >
              <X className="h-4 w-4" strokeWidth={2.25} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
