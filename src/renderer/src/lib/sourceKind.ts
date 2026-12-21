// Which kind of thing a source serves, and the one place that decides which source a browsing
// surface may settle on. The anime home/catalog/search and the manga section's pages each pick
// a source from the same list; before this module, several of them picked "whatever is first"
// - so with only a manga source installed, the anime home answered with a manga source's
// listings, and installing a manga source re-pointed the anime pages (see sources.tsx's
// first-install path). Every pick now runs through here, so the rule holds everywhere and is
// unit-tested once instead of being re-typed at six callsites.
import type { SourceInfo } from "@shared/types";

export type SourceKind = "anime" | "manga";

// The same synchronous test titleRoute.ts uses (the "apkm:" prefix Kotlin mints for manga
// extensions, and a JS source declares through the MANGA capability). Kept here too so this
// module has no import cycle with the router helper.
export function isMangaSourceId(sourceId: string): boolean {
  return sourceId.startsWith("apkm:");
}

export function sourceKindOf(source: Pick<SourceInfo, "id" | "capabilities">): SourceKind {
  return isMangaSourceId(source.id) || source.capabilities.includes("MANGA") ? "manga" : "anime";
}

export function sourcesOfKind(all: SourceInfo[] | undefined, kind: SourceKind): SourceInfo[] {
  return (all ?? []).filter((s) => sourceKindOf(s) === kind);
}

/**
 * The source a browsing surface should use: the active pick of its own kind if that source is
 * still installed, else the first installed source of its kind, else null. Never crosses
 * kinds - an anime surface never settles on a manga source (and vice versa), whatever the
 * active ids or install order happen to be.
 */
export function pickSourceOfKind(
  all: SourceInfo[] | undefined,
  kind: SourceKind,
  activeId: string | null,
): SourceInfo | undefined {
  const ofKind = sourcesOfKind(all, kind);
  return ofKind.find((s) => s.id === activeId) ?? ofKind[0];
}
