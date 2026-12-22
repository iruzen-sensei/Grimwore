import { useNavigate } from "@tanstack/react-router";
import { genreFilterFor } from "@/lib/genreLink";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/stores/uiStore";
import { useCatalogIntentStore } from "@/stores/catalogIntentStore";
import { sourceKindOf } from "@/lib/sourceKind";
import { useFilterCatalog } from "@/lib/persistedQuery";

/** A genre chip that opens the catalog pre-filtered by it, wherever the source's own catalog
 * filters actually have a matching genre option - otherwise it's just a label, since there'd be
 * nothing honest to open. Shared by the title detail page and the home hero carousel so both
 * behave identically; each caller still supplies its own pill styling via `className`. */
export function GenreChip({ genre, sourceId, className }: { genre: string; sourceId: string; className: string }) {
  const navigate = useNavigate();
  const setActiveSourceId = useUiStore((s) => s.setActiveSourceId);
  const setActiveMangaSourceId = useUiStore((s) => s.setActiveMangaSourceId);
  const requestCatalog = useCatalogIntentStore((s) => s.request);
  // The same key the catalog and the filter panel read, so this costs no extra request.
  const catalog = useFilterCatalog(sourceId);
  const target = genreFilterFor(catalog.data, genre);
  if (!target) return <span className={className}>{genre}</span>;
  // A manga title's chip opens the manga catalog (its own kind's browse surface), never the
  // anime catalog - and never re-points the anime pick at a manga source.
  const isManga = sourceKindOf({ id: sourceId, capabilities: [] as never }) === "manga" || sourceId.startsWith("apkm:");
  return (
    <button
      onClick={() => {
        if (isManga) {
          setActiveMangaSourceId(sourceId);
          useUiStore.getState().setBrowseKind("manga");
          requestCatalog({ sourceId, filters: { [target.filterId]: target.value } });
          void navigate({ to: "/catalog" });
          return;
        }
        setActiveSourceId(sourceId);
        requestCatalog({ sourceId, filters: { [target.filterId]: target.value } });
        void navigate({ to: "/catalog" });
      }}
      className={cn(className, "cursor-pointer transition-colors")}
    >
      {genre}
    </button>
  );
}
