import type { MediaSpan } from "@shared/types";

/**
 * Byte-range chunking of a downloaded episode's media file for playback.
 *
 * A downloaded HLS episode is one concatenated file, played through a synthetic playlist (see the
 * watch route's localFileLink). With one fragment for the whole file, hls.js must load all of it
 * into WebView memory before the first frame - fine for a TV episode, but a 3 GB movie exhausts
 * the heap and playback never starts. `#EXT-X-BYTERANGE` over the same URL cuts it into
 * segment-sized fragments the player streams one at a time; hls.js's demuxer instance is reused
 * across fragments of a playlist (PMT knowledge and half-assembled PES packets included), so any
 * byte boundary works, not just source segment edges.
 */

/** Downloads record exact per-segment spans (downloads.ts's downloadHls). This turns them into
 * playlist fragment lines. */
export function spansToPlaylistLines(spans: MediaSpan[]): { extinf: string; byterange: string }[] {
  return spans.map((span) => ({
    extinf: (span.durationMs / 1000).toFixed(4),
    byterange: `#EXT-X-BYTERANGE:${span.byteLength}@${span.byteOffset}`,
  }));
}

/** The chunks a downloaded media file is played in when its episode was saved without per-segment
 * spans (downloaded before they were recorded): fixed-size pieces, each at most `chunkBytes`.
 *
 * MPEG-TS tolerates any boundary (see above); fMP4 fragment files are a sequence of moof/mdat
 * box pairs whose lengths vary, so a chunk edge can fall inside a box - tolerated as well, since
 * the demuxer keeps whatever box bytes it has seen across fragments. 8 MB keeps a typical
 * 6-second 1080p segment whole while a 3 GB movie still loads in ~400 pieces. */
export const LEGACY_CHUNK_BYTES = 8 * 1024 * 1024;

/** No playlist fragment larger than this. hls.js materializes a whole fragment in memory before
 * its first frame, so a source that serves an entire movie as a single HLS segment (common for
 * movie links) would otherwise produce a single-fragment playlist demanding the whole file in
 * the heap at once - the exact scale where a downloaded episode still plays and a downloaded
 * 1.6 GB movie never starts. Segment-sized pieces behave like any other fragment; the same
 * boundary tolerance as legacyChunkSpans applies (TS anywhere, fMP4 mid-box in progressive mode).
 * At least as large as LEGACY_CHUNK_BYTES, so the fallback chunks are never re-split. */
export const MAX_FRAGMENT_BYTES = Math.max(32 * 1024 * 1024, LEGACY_CHUNK_BYTES);

/** `spans` with any too-large span cut into segment-sized pieces, duration split by bytes.
 * Small spans pass through untouched; the result always tiles the same byte range. */
function splitOversizedSpans(spans: MediaSpan[]): MediaSpan[] {
  if (spans.every((span) => span.byteLength <= MAX_FRAGMENT_BYTES)) return spans;
  const pieces: MediaSpan[] = [];
  for (const span of spans) {
    if (span.byteLength <= MAX_FRAGMENT_BYTES) {
      pieces.push(span);
      continue;
    }
    const count = Math.ceil(span.byteLength / MAX_FRAGMENT_BYTES);
    const pieceBytes = Math.ceil(span.byteLength / count);
    for (let i = 0; i < count; i++) {
      const byteLength = Math.min(pieceBytes, span.byteLength - i * pieceBytes);
      pieces.push({
        byteOffset: span.byteOffset + i * pieceBytes,
        byteLength,
        durationMs: Math.round((span.durationMs * byteLength) / span.byteLength),
      });
    }
  }
  return pieces;
}

/** Fixed-size spans over `size` bytes, `totalDurationMs` spread proportionally by length. */
export function legacyChunkSpans(size: number, totalDurationMs: number, chunkBytes = LEGACY_CHUNK_BYTES): MediaSpan[] {
  if (size <= 0) return [];
  const spans: MediaSpan[] = [];
  for (let offset = 0; offset < size; offset += chunkBytes) {
    const byteLength = Math.min(chunkBytes, size - offset);
    spans.push({ byteOffset: offset, byteLength, durationMs: Math.round((totalDurationMs * byteLength) / size) });
  }
  return spans;
}

/** Whether an episode's spans cover its file exactly once, with nothing missing or overlapping:
 * the only shape a playlist can be built from without risking a gap in playback. */
export function spansAreUsable(spans: MediaSpan[] | undefined, fileSizeBytes: number | null): spans is MediaSpan[] {
  if (!spans || spans.length === 0) return false;
  if (fileSizeBytes != null && spans.some((span) => span.byteOffset < 0 || span.byteLength <= 0 || span.byteOffset + span.byteLength > fileSizeBytes)) return false;
  let covered = 0;
  for (const span of [...spans].sort((a, b) => a.byteOffset - b.byteOffset)) {
    if (span.byteOffset !== covered) return false;
    covered += span.byteLength;
  }
  return fileSizeBytes == null || covered === fileSizeBytes;
}

/** The spans an episode's media file should be played in: its own recorded ones when they are
 * intact (with any oversized span split - see MAX_FRAGMENT_BYTES), else fixed-size chunks over a
 * known size. `null` when neither is available - the one case with no safe fragmentation, where
 * the caller falls back to a whole-file fragment. */
export function playbackSpans(spans: MediaSpan[] | undefined, fileSizeBytes: number | null, totalDurationMs: number | null): MediaSpan[] | null {
  if (spansAreUsable(spans, fileSizeBytes)) return splitOversizedSpans(spans);
  if (fileSizeBytes != null && fileSizeBytes > 0) return legacyChunkSpans(fileSizeBytes, totalDurationMs ?? 0);
  return null;
}
