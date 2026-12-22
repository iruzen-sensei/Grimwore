import { describe, expect, it } from "vitest";
import { downloadReplyCap } from "./downloadRangeCap";

describe("the open-ended Range reply cap (downloads scheme)", () => {
  const MB = 1024 * 1024;
  it("scales with the file: one fortieth of it", () => {
    expect(downloadReplyCap(400 * MB)).toBe(10 * MB);
  });
  it("floors at 3 MB so small files are not split into tiny replies", () => {
    expect(downloadReplyCap(40 * MB)).toBe(3 * MB); // exactly 1 MB scaled, floored
    expect(downloadReplyCap(1 * MB)).toBe(3 * MB);
  });
  it("ceils at 16 MB so a far seek still waits on one bounded reply", () => {
    expect(downloadReplyCap(4 * 1024 * MB)).toBe(16 * MB); // a 4 GB movie
  });
  it("matches the Android FilesServer's numbers (one rule, two platforms)", () => {
    // 2 GB download: scaled 51.2 MB -> ceiling 16 MB, the same replyCapFor there clamps to.
    expect(downloadReplyCap(2 * 1024 * MB)).toBe(16 * MB);
  });
});
