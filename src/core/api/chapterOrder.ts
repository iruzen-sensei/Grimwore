import type { MangaChapter } from "@shared/types";

/**
 * The chapter list in story order: the chapter you read first, to the chapter you read last.
 *
 * Sources are not consistent about this: some list a title's chapters oldest first, most scrape
 * the site's newest-first listing (achymanga, and most scrapers like it). The reading surfaces
 * (continue, next/previous in the reader, the chapter sheet) all want story order, so it is
 * established once, here, for every consumer.
 *
 * The chapter's own number settles it when it can: every chapter carrying a parseable number
 * means the list can be sorted ascending (ties keep the source's own order - two scanlators
 * releasing the same number, say). A single unparseable number anywhere leaves the list in the
 * source's order untouched - sorting a half-parsed list would silently reorder chapters by
 * garbage, and a wrong order is worse than an assumed one.
 */
export function orderChaptersForReading(chapters: MangaChapter[]): MangaChapter[] {
  if (chapters.length < 2) return chapters;
  const numbers = chapters.map(chapterNumber);
  if (numbers.some((value) => value === null)) return chapters;
  return chapters
    .map((chapter, index) => ({ chapter, index, number: numbers[index] as number }))
    .sort((a, b) => a.number - b.number || a.index - b.index)
    .map((entry) => entry.chapter);
}

/** The chapter's number as a float, or null when it does not carry one. */
export function chapterNumber(chapter: Pick<MangaChapter, "number" | "id">): number | null {
  const text = chapter.number?.trim();
  if (!text) return null;
  const direct = Number(text);
  if (Number.isFinite(direct)) return direct;
  // "Chapter 12.5", "Capítulo 3" - the last number in the string, which is the chapter's own.
  const match = /(\d+(?:[.,]\d+)?)(?!.*\d)/.exec(text.replace(/,/g, "."));
  return match ? Number(match[1]) : null;
}
