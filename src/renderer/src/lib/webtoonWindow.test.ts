import { describe, expect, it } from "vitest";
// The reader route file exports the window calculation for exactly this test - a route module
// with no side effects at import (createFileRoute registers a route, which is fine to import).
import { pageInLoadingWindow } from "../routes/read.$sourceId.$mangaId.$chapterId";

/**
 * The webtoon loading window is the app's whole memory story for long chapters (see the
 * reader's WindowedPage): one page behind, three ahead of the page being read. These bounds
 * are what a 50-page chapter measured 422 MB against 959 MB with - a change here is a change
 * to the peak RAM of reading, so it deserves a test of its own.
 */
describe("the webtoon loading window", () => {
  it("centres on the page being read: one behind, three ahead", () => {
    expect(pageInLoadingWindow(0, 0)).toBe(true);
    expect(pageInLoadingWindow(3, 0)).toBe(true);
    expect(pageInLoadingWindow(4, 0)).toBe(false);
    expect(pageInLoadingWindow(9, 10)).toBe(true); // one behind
    expect(pageInLoadingWindow(13, 10)).toBe(true); // three ahead
    expect(pageInLoadingWindow(14, 10)).toBe(false);
    expect(pageInLoadingWindow(8, 10)).toBe(false);
  });

  it("never goes below the first page", () => {
    expect(pageInLoadingWindow(0, 0)).toBe(true);
    expect(pageInLoadingWindow(1, 0)).toBe(true);
  });
});
