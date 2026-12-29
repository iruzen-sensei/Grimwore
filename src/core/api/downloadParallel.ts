// Fetching many small pieces of one download over several connections at once.
//
// The downloads this app makes are made of pieces - an HLS stream's segments, a manga chapter's
// pages, a chunked progressive download's byte ranges - and the same arithmetic covers all of
// them: fetched one at a time, every piece pays a full request round-trip (DNS, TCP, TLS, the
// server's own latency) before its first byte moves, and none of that time overlaps with any
// other piece. A 24-minute episode is ~700 segments; at 150ms of latency each that is nearly two
// minutes of pure waiting even on a line with bandwidth to spare. Fetching several pieces at
// once overlaps those round-trips - the same total bytes over more simultaneous connections,
// which is what download accelerators (aria2, IDM) do.
//
// What keeps this safe is that each piece still lands whole or not at all, in order, exactly as
// the sequential loop did:
//
// - Each piece is fetched into a spool of its own, `<target>.<index>.part`, whole (the port's
//   buffered path writes only after the last byte arrived). An interrupted fetch leaves its spool
//   half-written or absent but never touches the target - the all-or-nothing guarantee the
//   one-at-a-time loop gave.
// - Only the stitcher appends to the target, one piece at a time, strictly in order. A pause or
//   cancel aborts every in-flight fetch; the target's tail is always a completed piece, so a
//   resume starts from a known boundary - the spool of a piece that never finished is simply
//   fetched again, while the spools of pieces that did finish are reused as they are.
// - The spool names carry the piece's index, so a cancel's cleanup finds them next to the target
//   the same way the plain `.part` spool of a buffered fetch is found (downloadFilesAndSpools).
import { getPlatform } from "../platform";
import { getNetworkConfig } from "../networkConfig";

/** How many connections one download may actually use - the user's setting, clamped to 1-8. */
export function connectionLimit(): number {
  return Math.min(8, Math.max(1, Math.round(getNetworkConfig().connectionsPerDownload ?? 1)));
}

/** The HTTP statuses worth waiting out and trying the same request again: 429 (slow down) and
 *  the 502/503/504 gateway family - a CDN or proxy hiccuping on the way to one segment, not the
 *  file being gone. Anything else (a 404, a 403, a DNS failure) stands as-is. */
const TRANSIENT_STATUS = /HTTP 429|HTTP 50[234]/;

/** One attempt of a flaky piece of a download, refetched after a wait: two retries (3s, then 9s)
 *  before the error stands, so a 143-segment stream survives one bad gateway answer without also
 *  hanging forever on a server that is genuinely down. `delays` is the wait before each retry -
 *  the tests shorten it rather than sleeping. */
export async function retryTransient<T>(
  fetch: () => Promise<T>,
  options: { signal?: AbortSignal; delays?: number[] } = {},
): Promise<T> {
  const delays = options.delays ?? [3_000, 9_000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transient = TRANSIENT_STATUS.test(message) && attempt < delays.length && !options.signal?.aborted;
      if (!transient) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/** appendFile, with a read-then-write fallback for platforms that don't implement it (the
 * in-memory test platform): the download paths never call files.appendFile directly. */
export async function appendSpool(target: string, source: string): Promise<void> {
  const { files } = getPlatform();
  if (files.appendFile) return files.appendFile(target, source);
  const data = await files.readBytes(source);
  // A target that doesn't exist yet (the first piece of a fresh file) starts empty; join() is
  // not applicable to bytes, so writeBytes(append) semantics are built here.
  const existing = (await files.exists(target)) ? await files.readBytes(target) : new Uint8Array();
  const merged = new Uint8Array(existing.length + data.length);
  merged.set(existing);
  merged.set(data, existing.length);
  await files.writeBytes(target, merged);
  await files.remove(source);
}

/** One piece of a download: fetched into `path` (its spool), then handed to the stitcher. */
export interface ParallelPiece {
  /** The piece's index within the whole file (segment number, page number, chunk number). */
  index: number;
  /** Where the fetch lands. For HLS segments and MP4 chunks this is a spool beside the target;
   * for manga pages it is the page's own final file (pages are not concatenated). */
  path: string;
  /** True when stitching this piece replaces the target rather than appending - the first piece
   * of a fresh file, so a download restarted after a failure begins the file anew. */
  overwrite?: boolean;
  /** Fetches the piece into `path`. Resolves whole-or-nothing; rejects on failure or abort. */
  fetch: () => Promise<void>;
}

/**
 * Fetches `pieces` over up to `connectionLimit()` simultaneous connections, stitching each into
 * place in order. `appendPiece` moves a finished piece onto the target (rename for `overwrite`,
 * append otherwise); `onPiece` runs after each piece is in place, in order.
 *
 * Rejects with the lowest-index piece failure once the window has drained - after a pause or
 * cancel aborts every in-flight fetch, so those expected aborts are not misreported as the
 * download's own error - and with an AbortError when the run stopped because `signal` aborted.
 * A piece whose spool already exists is not fetched again: spools only ever exist whole, so a
 * resumed run picks up exactly the pieces it still needs.
 */
export async function fetchPiecesInParallel(options: {
  pieces: ParallelPiece[];
  appendPiece: (piece: ParallelPiece) => Promise<void>;
  onPiece?: (index: number) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { pieces, appendPiece, onPiece, signal } = options;
  if (pieces.length === 0) return;
  const limit = Math.min(connectionLimit(), pieces.length);
  // One connection is the app's original behaviour: the same spool per piece, but strictly one
  // after another - no window of overlapping round-trips.
  if (limit === 1) {
    for (const piece of pieces) {
      if (signal?.aborted) throw abortError();
      if (!(await getPlatform().files.exists(piece.path))) await piece.fetch();
      await appendPiece(piece);
      onPiece?.(piece.index);
    }
    return;
  }

  // Workers claim pieces by index; finished fetches wait in `ready` until the stitcher reaches
  // them. `tail` serializes the appends so the target only ever grows one whole piece at a time,
  // in order, whatever order the fetches complete in.
  let nextToFetch = 0;
  let cursor = 0;
  let failure: { index: number; error: unknown } | undefined;
  const ready = new Map<number, ParallelPiece>();
  let tail: Promise<void> = Promise.resolve();

  const drain = () => {
    tail = tail.then(async () => {
      // No failure check needed: a failed piece never enters `ready`, so the cursor naturally
      // stalls at the first missing index and nothing after it is stitched.
      while (ready.has(cursor)) {
        const piece = ready.get(cursor)!;
        ready.delete(cursor);
        await appendPiece(piece);
        onPiece?.(piece.index);
        cursor++;
      }
    }, (error) => {
      // An append failed (disk error): record it like a piece failure; the cursor stalls here.
      if (failure === undefined || cursor < failure.index) failure = { index: cursor, error };
    });
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const mine = nextToFetch++;
      if (mine >= pieces.length || signal?.aborted) return;
      if (failure !== undefined && mine >= failure.index) return; // stop fetching past a failure
      const piece = pieces[mine];
      try {
        if (!(await getPlatform().files.exists(piece.path))) await piece.fetch();
      } catch (error) {
        // An abort is the pause/cancel itself, not the download failing; a real error outranks
        // one, so it replaces an abort recorded earlier. Whatever ends up recorded is what the
        // caller's existing pause/cancel/failure handling keys on.
        if (failure === undefined || (isAbort(failure.error) && !isAbort(error))) failure = { index: mine, error };
        return;
      }
      ready.set(piece.index, piece);
      drain();
    }
  };

  const workers: Promise<void>[] = [];
  for (let i = 0; i < limit && i < pieces.length; i++) workers.push(worker());
  await Promise.all(workers);
  await tail;

  if (cursor < pieces.length) {
    // Everything fetched and stitched, or stalled: a stall with no recorded failure can only be
    // the signal aborting the window mid-flight (an aborting fetch never enters `ready`).
    throw failure?.error ?? abortError();
  }
  if (failure !== undefined) throw failure.error;
}

/** An Error named AbortError, matching what fetch rejects with on abort. */
export function abortError(): Error {
  return Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
