import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BookOpen } from "lucide-react";
import { hibiki } from "@/lib/hibiki";
import { pickSourceOfKind, sourcesOfKind } from "@/lib/sourceKind";
import { AnimeCard, PosterGridSkeleton, PosterRow, PosterRowSkeleton, PosterGrid } from "@/components/AnimeCard";
import { ErrorBanner } from "@/components/ErrorBanner";
import { MobileSearchButton } from "@/components/MobileSearchButton";
import { DownloadsButton } from "@/components/DownloadsIndicator";
import { MangaSourcePicker } from "@/components/MangaSourcePicker";
import { isMobile } from "@/lib/mobile";
import { useUiStore } from "@/stores/uiStore";
import { useFilterCatalog, usePersistedQueryOptions, readPersisted, writePersisted } from "@/lib/persistedQuery";
import { pickRelevanceSort } from "@/lib/catalogSort";
import type { AnimeTitle } from "@shared/types";

// The manga section's home: everything on it is manga - the source it browses, the rows it
// shows - so the anime home never mixes in manga sources' listings and the manga section never
// answers with an anime source. It reuses the anime home's own pieces (persisted rows, the
// same card, the same section chrome) so it reads as the same app, and its queries are keyed
// apart so neither page's cache answers the other's.
const HERO_SLIDE_COUNT = 5;
const POOL_WINDOW = 24;

/** Saved between visits like the anime home's pool (lib/persistedQuery), keyed apart. */
interface SavedPool { offset: number; titles: AnimeTitle[] }

export function MangaHomePage() {
  const { t } = useTranslation();
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => hibiki.sources.list() });
  const activeMangaSourceId = useUiStore((s) => s.activeMangaSourceId);
  // The section's whole point: only manga sources, ever, through the same shared rule the anime
  // pages use from their side (pickSourceOfKind) - so neither section answers with the other's
  // source, whatever the active ids or install order happen to be.
  const source = pickSourceOfKind(sources.data, "manga", activeMangaSourceId);
  const mangaSources = useMemo(() => sourcesOfKind(sources.data, "manga"), [sources.data]);
  const settings = useFilterCatalog(source?.id);
  const sortOptions = settings.data?.sortOptions ?? [];
  const sortMode = pickRelevanceSort(sortOptions);

  const settingsReady = settings.isFetched || settings.data !== undefined;
  const heroPersisted = usePersistedQueryOptions("manga-hero", source?.id, sortMode ?? "", () => hibiki.sources.search(source!.id, { limit: HERO_SLIDE_COUNT, sort: sortMode }));
  const hero = useQuery({
    queryKey: ["manga-hero", source?.id, sortMode ?? ""],
    enabled: !!source && settingsReady,
    staleTime: 30 * 60_000,
    ...heroPersisted,
  });

  const savedPool = useMemo(() => readPersisted<SavedPool>("manga-pool", source?.id, sortMode ?? ""), [source?.id, sortMode]);
  const poolOffset = useMemo(() => savedPool?.data.offset ?? Math.floor(Math.random() * 101), [source?.id]);
  const poolSeed = savedPool?.data.offset === poolOffset ? savedPool : undefined;
  const pool = useQuery({
    queryKey: ["manga-pool", source?.id, poolOffset, sortMode ?? ""],
    enabled: !!source && settingsReady,
    staleTime: 30 * 60_000,
    initialData: poolSeed?.data.titles,
    initialDataUpdatedAt: poolSeed?.savedAt,
    queryFn: async () => {
      let window = await hibiki.sources.search(source!.id, { offset: poolOffset, limit: POOL_WINDOW, sort: sortMode });
      if (window.length === 0 && poolOffset !== 0) window = await hibiki.sources.search(source!.id, { offset: 0, limit: POOL_WINDOW, sort: sortMode });
      writePersisted<SavedPool>("manga-pool", source!.id, sortMode ?? "", { offset: poolOffset, titles: window });
      return window;
    },
  });

  const continueReadingQuery = useQuery({ queryKey: ["mangaContinueReading"], queryFn: () => hibiki.manga.continueReading(12), staleTime: 30_000 });
  const readingRows = continueReadingQuery.data ?? [];
  const readingTitles = useQuery({
    queryKey: ["mangaContinueReadingTitles", readingRows.map((row) => `${row.sourceId}:${row.mangaId}`).join("|")],
    enabled: readingRows.length > 0,
    queryFn: () => hibiki.sources.cachedTitles(readingRows.map((row) => ({ sourceId: row.sourceId, animeId: row.mangaId }))),
    staleTime: 5 * 60_000,
  });
  const continueReading = useMemo(
    () =>
      readingRows
        .map((progress) => {
          const title = readingTitles.data?.[`${progress.sourceId}:${progress.mangaId}`]?.title ?? null;
          return title ? { title, progress } : null;
        })
        .filter((entry): entry is { title: AnimeTitle; progress: (typeof readingRows)[number] } => entry !== null),
    [readingRows, readingTitles.data],
  );

  const queryClient = useQueryClient();
  const refresh = () => Promise.all([
    sources.refetch(),
    ...(source ? [hero.refetch(), pool.refetch()] : []),
    queryClient.invalidateQueries({ queryKey: ["mangaContinueReading"] }),
  ]);

  const heroSlides = useMemo(() => hero.data ?? [], [hero.data]);
  const poolTitles = useMemo(() => pool.data ?? [], [pool.data]);
  const popular = useMemo(() => poolTitles.slice(0, 18), [poolTitles]);

  return <div className="relative min-h-full bg-app-bg pb-12">
    {isMobile && <div className="absolute right-3 z-10 flex items-center gap-2" style={{ top: "calc(0.5rem + var(--safe-top))" }}><DownloadsButton variant="artwork" /><MobileSearchButton overArtwork kind="manga" /></div>}
    {sources.isLoading && <MangaSkeleton />}
    {mangaSources.length === 0 && sources.isSuccess && <EmptyManga />}
    {source && <>
      {/* A compact hero: the top of the popular ranking. Same poster card the anime home uses;
          a full-bleed carousel would need its own chunk for little gain on a section page. */}
      <div className="px-8 pt-10 mobile:px-4 mobile:pt-[calc(3rem+var(--safe-top))]">
        <MangaSourcePicker compact />
        {hero.isError && pool.isError ? <ErrorBanner message={(hero.error as Error).message} className="mb-6" onRetry={() => void refresh()} /> : (
          heroSlides.length > 0 && <MangaSection title={t("manga.homeHeroTitle", { source: source.name })}>
            {isMobile
              ? <PosterRow>{heroSlides.slice(0, 10).map((slide) => <AnimeCard key={`${slide.sourceId}:${slide.id}`} anime={slide} />)}</PosterRow>
              : <PosterGrid>{heroSlides.map((slide) => <AnimeCard key={`${slide.sourceId}:${slide.id}`} anime={slide} />)}</PosterGrid>}
          </MangaSection>
        )}
        {continueReading.length > 0 && <MangaSection title={t("manga.continueReading")}>
          <PosterRow>{continueReading.map(({ title, progress }) => (
            <AnimeCard
              key={`${progress.sourceId}:${progress.mangaId}`}
              anime={title}
              progress={progress.read ? 100 : progress.pages > 0 ? (progress.page / progress.pages) * 100 : undefined}
            />
          ))}</PosterRow>
        </MangaSection>}
        {pool.isError && !hero.isError && <ErrorBanner message={(pool.error as Error).message} onRetry={() => void pool.refetch()} className="mb-6" />}
        <MangaSection title={t("manga.popularSection", { source: source.name })} action={t("manga.openCatalog")} to="/manga-catalog">
          {pool.isPending ? (isMobile ? <PosterRowSkeleton /> : <PosterGridSkeleton count={15} />) : pool.isError ? null : (
            isMobile ? <PosterRow>{popular.map(item => <AnimeCard key={`${item.sourceId}:${item.id}`} anime={item} />)}</PosterRow> : <PosterGrid>{popular.map(item => <AnimeCard key={`${item.sourceId}:${item.id}`} anime={item} />)}</PosterGrid>
          )}
        </MangaSection>
      </div>
    </>}
  </div>;
}

function MangaSection({ title, action, to, children }: { title: string; action?: string; to?: "/manga-catalog"; children: React.ReactNode }) {
  return <section className="mb-10">
    <div className="mb-5 flex items-center justify-between gap-3 mobile:mb-3">
      <h2 className="text-2xl font-bold tracking-[-.02em] text-text mobile:truncate mobile:text-[19px]">{title}</h2>
      {action && to && <Link to={to} className="text-sm font-semibold text-muted transition-colors hover:text-accent-text mobile:shrink-0 mobile:text-[13px]">{action} →</Link>}
    </div>
    {children}
  </section>;
}

function MangaSkeleton() {
  return <div className="px-8 pt-10 mobile:px-4 mobile:pt-[calc(3rem+var(--safe-top))]">
    <div className="skeleton mb-5 h-8 w-56 rounded-lg" />
    <PosterRowSkeleton />
    <div className="skeleton mt-10 mb-5 h-8 w-44 rounded-lg" />
    <PosterRowSkeleton />
  </div>;
}

function EmptyManga() {
  const { t } = useTranslation();
  return <div className="flex min-h-[calc(100vh-160px)] items-center justify-center p-8">
    <div className="max-w-sm text-center">
      <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-text/[.06]"><BookOpen className="h-6 w-6 text-muted" strokeWidth={1.75} /></div>
      <h1 className="text-xl font-bold text-text">{t("manga.emptyTitle")}</h1>
      <p className="mt-3 text-sm leading-6 text-muted">{t("manga.emptyText")}</p>
      <Link to="/sources" className="mt-6 inline-block rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-fg">{t("manga.openSources")}</Link>
    </div>
  </div>;
}
