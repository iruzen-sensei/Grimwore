import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BookOpen, Loader2 } from "lucide-react";
import { hibiki } from "@/lib/hibiki";
import { isMangaSourceId } from "@/lib/titleRoute";
import { AnimeCard, PosterGrid, PosterGridSkeleton } from "@/components/AnimeCard";
import { ErrorBanner } from "@/components/ErrorBanner";
import { isMobile } from "@/lib/mobile";
import { useUiStore } from "@/stores/uiStore";
import { useFilterCatalog } from "@/lib/persistedQuery";
import { MobileSearchButton } from "@/components/MobileSearchButton";
import { DownloadsButton } from "@/components/DownloadsIndicator";
import { PullToRefresh, refetchFromFirstPage } from "@/components/PullToRefresh";

// The manga section's catalog: the anime catalog's own body (poster grid, the source's own sort
// orders, pull-to-refresh, infinite pages), pointed only at manga-capable sources with its own
// pick - so browsing manga never re-points the anime catalog (item 2) and vice versa.
const PAGE_SIZE = 18;

export function MangaCatalogPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => hibiki.sources.list() });
  const activeMangaSourceId = useUiStore((s) => s.activeMangaSourceId);
  const mangaSources = useMemo(() => (sources.data ?? []).filter((s) => isMangaSourceId(s.id) || s.capabilities.includes("MANGA")), [sources.data]);
  const source = mangaSources.find((s) => s.id === activeMangaSourceId) ?? mangaSources[0];
  const settings = useFilterCatalog(source?.id);
  const sortOptions = settings.data?.sortOptions ?? [];
  const sort = useMemo(() => sortOptions.find((o) => o.id === "latest")?.id ?? sortOptions.find((o) => o.id === "popular")?.id ?? sortOptions[0]?.id, [sortOptions]);

  const list = useInfiniteQuery({
    queryKey: ["mangaCatalog", source?.id, sort ?? ""],
    enabled: !!source,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => hibiki.sources.search(source!.id, { offset: pageParam as number, limit: PAGE_SIZE, sort }),
    getNextPageParam: (lastPage, allPages) => (lastPage.length < PAGE_SIZE ? undefined : allPages.reduce((offset, page) => offset + page.length, 0)),
    staleTime: 10 * 60_000,
  });
  const items = useMemo(() => list.data?.pages.flatMap((page) => page) ?? [], [list.data]);

  return <div className="relative min-h-full bg-app-bg pb-12">
    {isMobile && <div className="absolute right-3 z-10 flex items-center gap-2" style={{ top: "calc(0.5rem + var(--safe-top))" }}><DownloadsButton variant="artwork" /><MobileSearchButton overArtwork /></div>}
    <div className="px-8 pt-10 mobile:px-4 mobile:pt-[calc(3rem+var(--safe-top))]">
      <div className="mb-6 flex items-end justify-between gap-3 mobile:mb-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-[-.02em] text-text mobile:truncate mobile:text-[22px]">{t("manga.catalogTitle")}</h1>
          <p className="mt-1 text-sm text-muted mobile:truncate">{source ? t("manga.catalogOf", { source: source.name }) : t("manga.catalogNone")}</p>
        </div>
        {source && <Link to="/manga-home" className="shrink-0 text-sm font-semibold text-muted transition-colors hover:text-accent-text">{t("manga.backHome")} →</Link>}
      </div>
      {sources.isLoading && <PosterGridSkeleton count={15} />}
      {sources.isSuccess && !source && (
        <div className="flex min-h-[50vh] items-center justify-center">
          <div className="max-w-sm text-center">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-text/[.06]"><BookOpen className="h-6 w-6 text-muted" strokeWidth={1.75} /></div>
            <h2 className="text-lg font-bold text-text">{t("manga.emptyTitle")}</h2>
            <p className="mt-3 text-sm leading-6 text-muted">{t("manga.emptyText")}</p>
            <Link to="/sources" className="mt-6 inline-block rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-fg">{t("manga.openSources")}</Link>
          </div>
        </div>
      )}
      {source && <>
        <PullToRefresh onRefresh={() => refetchFromFirstPage(queryClient, ["mangaCatalog", source.id, sort ?? ""])} />
        {list.isError && <ErrorBanner message={(list.error as Error).message} onRetry={() => void list.refetch()} className="mb-6" />}
        {list.isPending ? <PosterGridSkeleton count={15} /> : <PosterGrid>{items.map((item) => <AnimeCard key={`${item.sourceId}:${item.id}`} anime={item} />)}</PosterGrid>}
        {list.hasNextPage && (
          <div className="mt-8 flex justify-center">
            <button onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} className="inline-flex items-center gap-2 rounded-xl bg-text/[.08] px-5 py-2.5 text-sm font-bold text-text transition-colors hover:bg-text/[.14] disabled:opacity-60">
              {list.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />}{t("manga.loadMore")}
            </button>
          </div>
        )}
      </>}
    </div>
  </div>;
}
