import { describe, expect, it } from "vitest";
import { chapterNumber, orderChaptersForReading } from "./chapterOrder";
import type { MangaChapter } from "@shared/types";

const chapter = (id: string, number: string): MangaChapter => ({ id, number, title: `Chapter ${number}` });

describe("chapterNumber", () => {
  it("reads plain, decimal and padded numbers", () => {
    expect(chapterNumber({ id: "a", number: "5" })).toBe(5);
    expect(chapterNumber({ id: "a", number: "45.2" })).toBe(45.2);
    expect(chapterNumber({ id: "a", number: "007" })).toBe(7);
  });

  it("reads the number out of a decorated title field, commas included", () => {
    expect(chapterNumber({ id: "a", number: "Chapter 12.5" })).toBe(12.5);
    expect(chapterNumber({ id: "a", number: "Capítulo 3" })).toBe(3);
    expect(chapterNumber({ id: "a", number: "12,5" })).toBe(12.5);
  });

  it("refuses text without a number, and empty numbers", () => {
    expect(chapterNumber({ id: "a", number: "Extra omake" })).toBeNull();
    expect(chapterNumber({ id: "a", number: "" })).toBeNull();
    expect(chapterNumber({ id: "a", number: undefined as unknown as string })).toBeNull();
  });
});

describe("orderChaptersForReading", () => {
  it("puts a newest-first list into story order (achymanga and its like)", () => {
    const ordered = orderChaptersForReading([chapter("c5", "5"), chapter("c4", "4"), chapter("c3", "3")]);
    expect(ordered.map((c) => c.id)).toEqual(["c3", "c4", "c5"]);
  });

  it("leaves an oldest-first list alone", () => {
    const oldestFirst = [chapter("c1", "1"), chapter("c2", "2")];
    expect(orderChaptersForReading(oldestFirst)).toEqual(oldestFirst);
  });

  it("sorts by number, not by string: 10 comes after 9", () => {
    const ordered = orderChaptersForReading([chapter("c10", "10"), chapter("c9", "9"), chapter("c1", "1")]);
    expect(ordered.map((c) => c.id)).toEqual(["c1", "c9", "c10"]);
  });

  it("keeps the source's own order between equal numbers (two scanlators of one chapter)", () => {
    const a = { ...chapter("scan-a", "5"), scanlator: "A" };
    const b = { ...chapter("scan-b", "5"), scanlator: "B" };
    const ordered = orderChaptersForReading([b, a, chapter("c6", "6")]);
    expect(ordered.map((c) => c.id)).toEqual(["scan-b", "scan-a", "c6"]);
  });

  it("one unparseable number leaves the whole list in the source's order", () => {
    const list = [chapter("c2", "2"), { ...chapter("extra", "Omake"), number: "Omake" }, chapter("c1", "1")];
    expect(orderChaptersForReading(list)).toEqual(list);
  });

  it("empty and single-chapter lists pass through", () => {
    expect(orderChaptersForReading([])).toEqual([]);
    const one = [chapter("c1", "1")];
    expect(orderChaptersForReading(one)).toEqual(one);
  });
});
