// Byte-range chunking of a downloaded episode's media file (lib/downloadSpans.ts): when recorded
// per-segment spans are used as-is, when they are rejected, and the fixed-size fallback.
import { describe, expect, it } from "vitest";
import { LEGACY_CHUNK_BYTES, legacyChunkSpans, playbackSpans, spansAreUsable, spansToPlaylistLines } from "./downloadSpans";
import type { MediaSpan } from "@shared/types";

const span = (byteOffset: number, byteLength: number, durationMs = 6000): MediaSpan => ({ byteOffset, byteLength, durationMs });

describe("spansAreUsable", () => {
  it("accepts spans that cover the file exactly once", () => {
    expect(spansAreUsable([span(0, 4), span(4, 6)], 10)).toBe(true);
  });

  it("accepts out-of-order spans that still tile the file", () => {
    expect(spansAreUsable([span(4, 6), span(0, 4)], 10)).toBe(true);
  });

  it("rejects a gap or an overlap", () => {
    expect(spansAreUsable([span(0, 4), span(5, 5)], 10)).toBe(false);
    expect(spansAreUsable([span(0, 5), span(4, 6)], 10)).toBe(false);
  });

  it("rejects spans running past the file", () => {
    expect(spansAreUsable([span(0, 4), span(4, 7)], 10)).toBe(false);
  });

  it("rejects a total shorter than the file (a truncated download)", () => {
    expect(spansAreUsable([span(0, 4)], 10)).toBe(false);
  });

  it("accepts spans with no size to check against", () => {
    expect(spansAreUsable([span(0, 4), span(4, 6)], null)).toBe(true);
  });

  it("rejects nothing recorded at all", () => {
    expect(spansAreUsable([], 10)).toBe(false);
    expect(spansAreUsable(undefined, 10)).toBe(false);
  });
});

describe("legacyChunkSpans", () => {
  it("chunks a file over the 2 GB int boundary without losing the tail", () => {
    // 3.1 GB, as the file that started this: 3,328,600,320 bytes.
    const size = 3_328_600_320;
    const spans = legacyChunkSpans(size, 7_200_000);
    expect(spans.length).toBe(Math.ceil(size / LEGACY_CHUNK_BYTES));
    expect(spans.at(-1)).toMatchObject({ byteOffset: LEGACY_CHUNK_BYTES * (spans.length - 1), byteLength: size - LEGACY_CHUNK_BYTES * (spans.length - 1) });
    // Every chunk boundary lands exactly where the previous ended.
    for (let i = 1; i < spans.length; i++) expect(spans[i].byteOffset).toBe(spans[i - 1].byteOffset + spans[i - 1].byteLength);
    // Numbers stay exact above 2^31 - no int-style truncation anywhere.
    expect(spans.at(-1)!.byteOffset + spans.at(-1)!.byteLength).toBe(size);
  });

  it("spreads the duration across chunks by length", () => {
    const spans = legacyChunkSpans(2_000, 1_000, 600);
    expect(spans.map(({ byteLength, durationMs }) => [byteLength, durationMs])).toEqual([[600, 300], [600, 300], [600, 300], [200, 100]]);
  });

  it("produces nothing for an empty file", () => {
    expect(legacyChunkSpans(0, 1_000)).toEqual([]);
  });
});

describe("playbackSpans", () => {
  it("prefers intact recorded spans", () => {
    const recorded = [span(0, 4), span(4, 6)];
    expect(playbackSpans(recorded, 10, 10_000)).toBe(recorded);
  });

  it("falls back to fixed chunks when the spans don't match the file", () => {
    expect(playbackSpans([span(0, 4)], 10, 10_000)).toEqual(legacyChunkSpans(10, 10_000));
  });

  it("falls back to fixed chunks when nothing was recorded", () => {
    expect(playbackSpans(undefined, 25_000_000, 7_200_000)).toEqual(legacyChunkSpans(25_000_000, 7_200_000));
  });

  it("yields null only when neither spans nor a size exist", () => {
    expect(playbackSpans(undefined, null, 7_200_000)).toBeNull();
  });
});

describe("spansToPlaylistLines", () => {
  it("emits one #EXTINF and one #EXT-X-BYTERANGE per span, offsets explicit", () => {
    expect(spansToPlaylistLines([span(0, 1024, 4000), span(1024, 2048, 6000)])).toEqual([
      { extinf: "4.0000", byterange: "#EXT-X-BYTERANGE:1024@0" },
      { extinf: "6.0000", byterange: "#EXT-X-BYTERANGE:2048@1024" },
    ]);
  });

  it("keeps byte offsets exact past the 32-bit boundary", () => {
    const lines = spansToPlaylistLines([span(2_147_483_648, 8_388_608, 6000)]);
    expect(lines[0].byterange).toBe(`#EXT-X-BYTERANGE:8388608@2147483648`);
  });
});
