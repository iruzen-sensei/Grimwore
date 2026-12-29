import { useNavigate } from "@tanstack/react-router";
import { genreFilterFor } from "@/lib/genreLink";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/stores/uiStore";
import { useCatalogIntentStore } from "@/stores/catalogIntentStore";
import { sourceKindOf } from "@/lib/sourceKind";
import { useFilterCatalog } from "@/lib/persistedQuery";

/** A genre chip that opens the catalog on everything related to it: through the source's own
 * genre filter when one matches by name, and as a text search of the same source otherwise (an
 * actress name, a studio, a category the source never declared). Shared by the title detail page
 * and the home hero carousel so both behave identically; each caller still supplies its own
 * pill styling via `className`. */
export function GenreChip({ genre, sourceId, className }: { genre: string; sourceId: string; className: string }) {
  const navigate = useNavigate();
  const setActiveSourceId = useUiStore((s) => s.setActiveSourceId);
  const setActiveMangaSourceId = useUiStore((s) => s.setActiveMangaSourceId);
  const requestCatalog = useCatalogIntentStore((s) => s.request);
  // The same key the catalog and the filter panel read, so this costs no extra request.
  const catalog = useFilterCatalog(sourceId);
  const target = genreFilterFor(catalog.data, genre);
  // A manga title's chip keeps the manga slot in step (search and the sources page read it), but
  // the catalog itself has one surface now: the intent also switches it to this source.
  const isManga = sourceKindOf({ id: sourceId, capabilities: [] as never }) === "manga" || sourceId.startsWith("apkm:");
  return (
    <button
      onClick={() => {
        // With a matching genre option the source's own filter narrows the catalog; without one
        // (an actress name, a studio, a category the source never declared as a filter) the tag
        // becomes a text search of the same source - "everything related to that tag", which is
        // what the chip promises either way.
        const intent = target
          ? { sourceId, filters: { [target.filterId]: target.value } as const }
          : { sourceId, filters: {} as Record<string, never>, query: genre };
        if (isManga) setActiveMangaSourceId(sourceId);
        setActiveSourceId(sourceId);
        requestCatalog(intent);
        void navigate({ to: "/catalog" });
      }}
      data-density="chip"
      className={cn(
        // Apple's chip scale: 13px caption text in a 32px (desktop) / 36px (phone) capsule -
        // comfortably over the touch floor for a chip without the 44px of a primary control,
        // which made these read as oversized buttons rather than tags.
        "inline-flex min-h-8 items-center rounded-full px-3 text-[13px] font-semibold mobile:min-h-9 mobile:px-3.5 cursor-pointer transition-colors",
        className,
      )}
    >
      {genre}
    </button>
  );
}
