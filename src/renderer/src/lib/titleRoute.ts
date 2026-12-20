import type { AnimeTitle } from "@shared/types";

/**
 * Where a title's card leads: a manga source's ids ("apkm:", and any source whose id carries the
 * manga kind - see SourceInfo.kind) open the manga page, everything else the anime page. Cards,
 * the home hero and the downloads screen all ask this one place, so a mixed grid needs no
 * per-callsite logic and a new kind only ever lands here.
 */
export function isMangaSourceId(sourceId: string): boolean {
  // The APK id prefixes are the source of truth for platform sources (the Kotlin side mints
  // "apk:" for anime extensions and "apkm:" for manga ones); a JS source declares its kind
  // through the MANGA capability, which the sources screen surfaces as "apkm:" too once
  // assigned - the prefix check stays the one cheap, synchronous test the renderer can do
  // without waiting on a sources list query.
  return sourceId.startsWith("apkm:");
}

/** The route a title's card leads to, as TanStack Link props. */
export function titleRoute(title: Pick<AnimeTitle, "sourceId" | "id">): { to: string; params: { sourceId: string; animeId?: string; mangaId?: string } } {
  if (isMangaSourceId(title.sourceId)) {
    return { to: "/manga/$sourceId/$mangaId", params: { sourceId: title.sourceId, mangaId: title.id } };
  }
  return { to: "/anime/$sourceId/$animeId", params: { sourceId: title.sourceId, animeId: title.id } };
}
