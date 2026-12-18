// Byte-range chunking of a downloaded episode's media file (lib/downloadSpans.ts): when recorded
// per-segment spans are used as-is, when they are rejected, and the fixed-size fallback.
import { describe, expect, it } from "vitest";
import { LEGACY_CHUNK_BYTES, MAX_FRAGMENT_BYTES, legacyChunkSpans, playbackSpans, spansAreUsable, spansToPlaylistLines } from "./downloadSpans";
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

describe("oversized spans (a movie served as one HLS segment)", () => {
  // A 1.63 GB movie, one span: the download's own recording of a source that serves the whole
  // file as a single segment. spansAreUsable accepts it - it tiles the file exactly - but one
  // 1.63 GB playlist fragment would have to be held whole in the player's heap.
  const movieBytes = 1_630_000_000;
  const singleGiant = [span(0, movieBytes, 7_200_000)];

  it("the single giant span is exactly what the downloader records", () => {
    expect(spansAreUsable(singleGiant, movieBytes)).toBe(true);
  });

  it("splits it into pieces no larger than MAX_FRAGMENT_BYTES", () => {
    const pieces = playbackSpans(singleGiant, movieBytes, 7_200_000)!;
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.byteLength).toBeLessThanOrEqual(MAX_FRAGMENT_BYTES);
  });

  it("the pieces still tile the file exactly, in order, with no gap or overlap", () => {
    const pieces = playbackSpans(singleGiant, movieBytes, 7_200_000)!;
    let offset = 0;
    for (const piece of pieces) {
      expect(piece.byteOffset).toBe(offset);
      expect(piece.byteLength).toBeGreaterThan(0);
      offset += piece.byteLength;
    }
    expect(offset).toBe(movieBytes);
  });

  it("durations split proportionally, keeping the movie's total", () => {
    const pieces = playbackSpans(singleGiant, movieBytes, 7_200_000)!;
    const total = pieces.reduce((sum, piece) => sum + piece.durationMs, 0);
    expect(Math.abs(total - 7_200_000)).toBeLessThanOrEqual(pieces.length);
  });

  it("keeps byte offsets exact past the 32-bit boundary while splitting", () => {
    // A 3.1 GB movie: splitting must survive offsets beyond the 32-bit int range.
    const giantBytes = 3_100_000_000;
    const pieces = playbackSpans([span(0, giantBytes, 10_800_000)], giantBytes, 10_800_000)!;
    const past32Bits = pieces.filter((piece) => piece.byteOffset >= 2_147_483_648);
    expect(past32Bits.length).toBeGreaterThan(0);
    let offset = 0;
    for (const piece of pieces) {
      expect(piece.byteOffset).toBe(offset);
      offset += piece.byteLength;
    }
    expect(offset).toBe(giantBytes);
  });

  it("leaves normal-sized spans untouched (same values, no re-splitting)", () => {
    const recorded = [span(0, 4), span(4, 6)];
    expect(playbackSpans(recorded, 10, 10_000)).toBe(recorded);
  });

  it("a playlist of the pieces stays a valid EXT-X-BYTERANGE sequence", () => {
    const pieces = playbackSpans(singleGiant, movieBytes, 7_200_000)!;
    const lines = spansToPlaylistLines(pieces);
    expect(lines).toHaveLength(pieces.length);
    expect(lines[0].byterange).toBe(`#EXT-X-BYTERANGE:${pieces[0].byteLength}@0`);
    expect(lines[lines.length - 1].byterange).toBe(
      `#EXT-X-BYTERANGE:${pieces[pieces.length - 1].byteLength}@${pieces[pieces.length - 1].byteOffset}`,
    );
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
