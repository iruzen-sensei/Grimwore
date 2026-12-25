import type { HibikiApi } from "@shared/hibikiApi";
import { IPC } from "@shared/ipc";
import { downloadKeyId, downloadKeyOf } from "@shared/downloadKey";
import { subtitleTextToVtt } from "@shared/subtitles";
import type { ActiveDownload, DownloadedParts, DownloadedSubtitle, DownloadProgress, DownloadRequest, MediaSpan, PlayerLink } from "@shared/types";
import type { ExtensionRuntime } from "../extensions/runtime";
import {
  cacheAnime,
  cachePlaybackGroups,
  deleteDownloadedEpisodeRow,
  getDownloadedEpisode,
  listDownloadedEpisodes,
  recordDownloadedEpisode,
} from "../offlineCache";
import { logger } from "../logger";
import { getNetworkConfig, onNetworkConfigChange } from "../networkConfig";
import { getPlatform } from "../platform";
import { fetchPiecesInParallel, connectionLimit, appendSpool, type ParallelPiece } from "./downloadParallel";

// Same ordering as the watch page's own selectPlayerLink (see the route file) - a direct,
// playable link over a third-party embed page, since only the former can actually be fetched and
// saved to disk from here.
const LINK_TYPE_PRIORITY: Record<string, number> = { DIRECT_HLS: 0, DIRECT_MP4: 0, DIRECT_DASH: 1, EMBED: 2 };

function selectPlayerLink(links: PlayerLink[], preferredQuality?: string | null, preferredPlayer?: string | null): PlayerLink | undefined {
  if (links.length === 0) return undefined;
  const sorted = [...links].sort((a, b) => (LINK_TYPE_PRIORITY[a.type] ?? 0) - (LINK_TYPE_PRIORITY[b.type] ?? 0));
  // Only ever a preference, not a hard requirement - a quality the picker offered when the dialog
  // was open (e.g. a source whose availability shifts between requests) not being present in this
  // fetch just falls back to the same type-priority pick as if nothing had been requested.
  if (preferredQuality) {
    // The exact pick first (two players can both offer a "1080p"), then the quality from any player.
    const match =
      (preferredPlayer ? sorted.find((l) => l.quality === preferredQuality && l.playerName === preferredPlayer) : undefined) ??
      sorted.find((l) => l.quality === preferredQuality);
    if (match) return match;
  }
  return sorted[0];
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "untitled";
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

// One entry per episode with a download that's running *or paused* - a paused download keeps its
// entry (and its partial file) around so resume can pick up where it left off; only an explicit
// cancel removes it. `controller` is per attempt, not per download: pausing aborts the current one
// but the episode's entry (and its resume point below) survives for the next `controller` a resume
// creates.
interface DownloadState {
  request: DownloadRequest;
  runtime: ExtensionRuntime;
  link: PlayerLink;
  outFile: string;
  controller: AbortController;
  cancelled: boolean;
  // True only while a fetch for this download is actually in flight - a cancel that arrives while
  // paused (nothing in flight) has nothing for `controller.abort()` to interrupt, so it needs to
  // know to do the cleanup itself instead of relying on runDownload's catch block to get triggered.
  running: boolean;
  // HLS resume point - the streams (the video, plus its audio when that comes separately) only need
  // resolving once, then each just tracks how far through its segments its file already goes.
  hlsTracks?: HlsTrack[];
  // The files saved beside `outFile` (separate audio, fMP4 init segments).
  parts: DownloadedParts;
  // Summed from the playlist's own #EXTINF values the moment it's resolved - the real total
  // duration, for the synthetic single-file HLS playlist the watch page wraps a downloaded .ts in
  // to play it back (see localFileLink in the watch route) instead of a made-up placeholder.
  durationMs?: number;
  // DIRECT_MP4 resume point.
  bytesReceived: number;
  // True while an errored download's entry is kept around: its partial file and resume point stay
  // with it, so a retry (or a fresh `start` of the same episode) continues where it stopped
  // instead of beginning from byte 0. Set by runDownload's catch, cleared when it runs again.
  errored?: boolean;
  // How many automatic retries a transient failure has used (a rate-limited or briefly
  // unreachable source), and where the download stood when the last one happened - progress
  // past that point resets the count, so a long download that hits the odd 429 never runs out.
  retryCount?: number;
  errorPercent?: number;
  // The resume journal's serialization chain (see writeJournal) and its throttle timestamp.
  journalWrite?: Promise<void>;
  journalAt?: number;
  // The last percent reported to the renderer - carried over into a "paused" status so the chip
  // keeps showing where it actually left off instead of resetting to 0 until the next real
  // progress tick arrives after resuming.
  lastPercent: number;
  // Speed measurement: total bytes that landed (video, audio, chunks - everything onProgress
  // counted), and a rolling window of (time, bytes) samples to average over. Cumulative bytes
  // drive the window; a resumed download keeps its window empty, so its first speed reading is
  // measured afresh, not averaged against a gap it was paused for.
  speedBytes: number;
  speedWindow: { at: number; bytes: number }[];
}

async function fetchText(url: string, headers: Record<string, string> | null | undefined, signal: AbortSignal): Promise<string> {
  const res = await getPlatform().http.request({ url, headers: headers ?? undefined, signal });
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  return res.body;
}

/** Records bytes that just landed and answers the smoothed bytes/second over the last ~5s of
 * samples. Called on every progress tick; the window keeps up to eight samples, so a burst of
 * ticks averages out rather than flashing a per-tick spike. */
function speedOf(state: DownloadState, justLanded?: number): number | undefined {
  if (justLanded !== undefined) state.speedBytes += justLanded;
  const now = Date.now();
  state.speedWindow.push({ at: now, bytes: state.speedBytes });
  // Keep 5 seconds of history; a window shorter than a second has nothing to measure yet.
  while (state.speedWindow.length > 1 && now - state.speedWindow[0].at > 5_000) state.speedWindow.shift();
  const first = state.speedWindow[0];
  const elapsed = (now - first.at) / 1000;
  if (elapsed < 1) return undefined;
  return Math.round((state.speedBytes - first.bytes) / elapsed);
}
type Headers = Record<string, string> | null | undefined;

/** One HLS stream being saved into its own file. */
interface HlsTrack {
  kind: "video" | "audio";
  filePath: string;
  headers: Headers;
  playlistUrl: string;
  /** The fMP4 init segment, saved first into a file of its own. */
  init?: { uri: string; filePath: string; done: boolean };
  segmentUris: string[];
  nextIndex: number;
  /** Each segment's own #EXTINF duration, in milliseconds, in segment order - what a recorded
   * span's fragment is labelled with in the playback playlist. */
  segmentDurationMs: number[];
  /** Where each already-saved segment landed in `filePath`: its byte range and duration. Recorded
   * as segments are appended so playback can load the file in segment-sized pieces instead of one
   * whole-file fragment (see lib/downloadSpans.ts). */
  spans: MediaSpan[];
}

/** An attribute of an HLS tag line (`NAME="value"` or `NAME=value`), unquoted. */
function tagAttribute(line: string, name: string): string | undefined {
  const match = new RegExp(`[:,]${name}=("([^"]*)"|[^,]*)`).exec(line);
  return match ? (match[2] ?? match[1]) : undefined;
}

/** Resolves a master playlist down to a single media playlist by taking its first listed variant
 * - a direct PlayerLink's own `quality` was already picked upstream, so this only exists to unwrap
 * the occasional source that still hands back a master playlist instead of the final media one.
 * When that variant's sound is a separate rendition, its URL comes back as `audioUrl`. */
async function resolveMediaPlaylist(url: string, headers: Headers, signal: AbortSignal): Promise<{ url: string; text: string; audioUrl?: string }> {
  let currentUrl = url;
  let text = await fetchText(currentUrl, headers, signal);
  let audioUrl: string | undefined;
  if (text.includes("#EXT-X-STREAM-INF")) {
    const lines = text.split("\n").map((l) => l.trim());
    const infIndex = lines.findIndex((l) => l.startsWith("#EXT-X-STREAM-INF"));
    const variantLine = lines.slice(infIndex + 1).find((l) => l && !l.startsWith("#"));
    if (!variantLine) throw new Error("empty master playlist");
    const group = tagAttribute(lines[infIndex], "AUDIO");
    const renditions = group
      ? lines.filter((l) => l.startsWith("#EXT-X-MEDIA:") && tagAttribute(l, "TYPE") === "AUDIO" && tagAttribute(l, "GROUP-ID") === group && tagAttribute(l, "URI"))
      : [];
    const rendition = renditions.find((l) => tagAttribute(l, "DEFAULT") === "YES") ?? renditions[0];
    if (rendition) audioUrl = new URL(tagAttribute(rendition, "URI")!, currentUrl).toString();
    currentUrl = new URL(variantLine, currentUrl).toString();
    text = await fetchText(currentUrl, headers, signal);
  }
  return { url: currentUrl, text, audioUrl };
}

/** The segments of a media playlist, its fMP4 init segment, its total #EXTINF duration and that
 * duration split per segment (rounded to whole milliseconds, in segment order). */
function parseMediaPlaylist(text: string): { segmentUris: string[]; initUri?: string; durationSeconds: number; segmentDurationMs: number[] } {
  if (/#EXT-X-KEY:METHOD=(?!NONE)/i.test(text)) throw new Error("an encrypted stream isn't supported");
  if (/#EXT-X-BYTERANGE/i.test(text)) throw new Error("a byte-range playlist isn't supported");
  const segmentUris: string[] = [];
  const segmentDurationMs: number[] = [];
  let initUri: string | undefined;
  let durationSeconds = 0;
  let pendingExtinf = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("#EXT-X-MAP:")) {
      if (initUri !== undefined) throw new Error("a playlist with several init segments isn't supported");
      if (tagAttribute(line, "BYTERANGE")) throw new Error("a byte-range playlist isn't supported");
      initUri = tagAttribute(line, "URI");
      continue;
    }
    const extinf = /^#EXTINF:([\d.]+)/.exec(line);
    if (extinf) {
      pendingExtinf = Number(extinf[1]);
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    segmentUris.push(line);
    durationSeconds += pendingExtinf;
    segmentDurationMs.push(Math.round(pendingExtinf * 1000));
    pendingExtinf = 0;
  }
  if (segmentUris.length === 0) throw new Error("the playlist has no segments");
  return { segmentUris, initUri, durationSeconds, segmentDurationMs };
}

/** Resolves one stream and decides the files it lands in: `<base><suffix>.<ext>`, plus an
 * `.init.mp4` beside it for fMP4. */
async function prepareHlsTrack(kind: HlsTrack["kind"], url: string, headers: Headers, base: string, signal: AbortSignal) {
  const resolved = await resolveMediaPlaylist(url, headers, signal);
  const media = parseMediaPlaylist(resolved.text);
  const suffix = kind === "audio" ? ".audio" : "";
  // fMP4 fragments only play behind their init segment; packed audio (.aac) keeps its own type.
  const firstSegmentPath = new URL(media.segmentUris[0], resolved.url).pathname.toLowerCase();
  const ext = media.initUri ? "m4s" : kind === "audio" && firstSegmentPath.endsWith(".aac") ? "aac" : "ts";
  const track: HlsTrack = {
    kind,
    filePath: `${base}${suffix}.${ext}`,
    headers,
    playlistUrl: resolved.url,
    init: media.initUri ? { uri: media.initUri, filePath: `${base}${suffix}.init.mp4`, done: false } : undefined,
    segmentUris: media.segmentUris,
    nextIndex: 0,
    segmentDurationMs: media.segmentDurationMs,
    spans: [],
  };
  return { track, durationSeconds: media.durationSeconds, audioUrl: resolved.audioUrl, segmentDurationMs: media.segmentDurationMs };
}

/** Downloads whatever's left of an HLS stream (from each track's `nextIndex` on - 0 for a fresh
 * start, wherever a previous pause left off otherwise) and appends each segment's raw bytes to that
 * track's file - MPEG-TS, packed AAC and fMP4 fragments are all made to be concatenated, so the
 * result plays without an ffmpeg remux this app doesn't bundle. A separate audio track (the link's
 * `audioUrl`, or the master playlist's audio rendition) is saved the same way into a file of its
 * own, and an fMP4 init segment into one more; offline playback pairs them up again. AES-encrypted
 * and byte-range streams aren't supported - those surface as a plain thrown error, which the caller
 * reports back as a failed download rather than silently producing an undecodable file.
 *
 * Each segment is written only once it has fully arrived (`buffered`), so a pause in the middle of
 * one leaves the file ending exactly at the previous segment and resume appends it whole. */
/** The percent so far, plus the bytes that landed since the previous tick when the call site
 * knows them (a stitched piece, a streamed chunk) - what the speed readout averages over. */
type ProgressReporter = (percent: number, justLanded?: number) => void;

async function downloadHls(state: DownloadState, onProgress: ProgressReporter): Promise<void> {
  const { link, controller } = state;
  if (!state.hlsTracks) {
    const base = state.outFile.replace(/\.[^./\\]+$/, "");
    const guessedOutFile = state.outFile;
    const video = await prepareHlsTrack("video", link.url, link.headers, base, controller.signal);
    const tracks = [video.track];
    const audioUrl = link.audioUrl ?? video.audioUrl;
    const audio = audioUrl ? await prepareHlsTrack("audio", audioUrl, link.audioHeaders ?? link.headers, base, controller.signal) : undefined;
    if (audio) tracks.push(audio.track);
    state.outFile = video.track.filePath;
    state.parts = {
      ...(video.track.init ? { videoInit: video.track.init.filePath } : {}),
      ...(audio ? { audio: audio.track.filePath } : {}),
      ...(audio?.track.init ? { audioInit: audio.track.init.filePath } : {}),
    };
    state.hlsTracks = tracks;
    // The journal resolveAndRunDownload already wrote sits beside the *guessed* file name; the
    // real one can differ (a separate audio track, fMP4 over .ts). Move it: drop the stale file
    // and checkpoint beside the real one, so nothing half-named lingers and a kill from here on
    // recovers from the right path.
    if (guessedOutFile !== state.outFile) {
      const stale = journalPath(guessedOutFile);
      state.journalWrite = (state.journalWrite ?? Promise.resolve()).then(() => getPlatform().files.remove(stale).catch(() => undefined));
    }
    writeJournal(state, "downloading", true);
    // #EXTINF is mandatory per segment in the HLS spec, so this is normally an exact total: only
    // left unset (falling back to the watch page's own placeholder) if the playlist is malformed
    // enough to have none of them at all.
    if (video.durationSeconds > 0) state.durationMs = Math.round(video.durationSeconds * 1000);
  }
  const tracks = state.hlsTracks;
  // A resumed track re-resolves its stream before fetching anything: the playlist and segment
  // addresses it saved are typically signed with an expiry, and a download that sat half-done
  // through a pause, an error or a whole app restart outlives them - every resumed fetch would
  // come back 403 while the files on disk are perfectly fine. When the stream still lists the
  // same segment count, the fresh addresses take over; when it doesn't (a live stream's window
  // moved), the saved ones are what there is, and a fetch that fails on them says so as ever.
  if (tracks.some((track) => track.nextIndex > 0)) {
    try {
      const base = state.outFile.replace(/\.[^./\\]+$/, "");
      const video = await prepareHlsTrack("video", link.url, link.headers, base, controller.signal);
      const audioUrl = link.audioUrl ?? video.audioUrl;
      const audio = audioUrl ? await prepareHlsTrack("audio", audioUrl, link.audioHeaders ?? link.headers, base, controller.signal) : undefined;
      for (const track of tracks) {
        const fresh = track.kind === "video" ? video.track : audio?.track;
        if (fresh && fresh.segmentUris.length === track.segmentUris.length) {
          track.playlistUrl = fresh.playlistUrl;
          track.segmentUris = fresh.segmentUris;
        }
      }
    } catch {
      // The re-resolution itself failed (the source is down right now): the saved addresses are
      // tried exactly as they always were.
    }
  }
  const total = tracks.reduce((sum, track) => sum + track.segmentUris.length + (track.init ? 1 : 0), 0);
  const reportProgress = (justLanded?: number) => {
    const done = tracks.reduce((sum, track) => sum + track.nextIndex + (track.init?.done ? 1 : 0), 0);
    onProgress(Math.round((done / total) * 100), justLanded);
  };

  for (const track of tracks) {
    const fetchPiece = async (uri: string, filePath: string, append: boolean, what: string) => {
      try {
        return await getPlatform().downloads.fetchToFile({
          url: new URL(uri, track.playlistUrl).toString(),
          headers: track.headers ?? undefined,
          filePath,
          append,
          buffered: true,
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof Error && /^HTTP \d+$/.test(error.message)) throw new Error(`${track.kind} ${what}: ${error.message}`);
        throw error;
      }
    };
    if (track.init && !track.init.done) {
      await fetchPiece(track.init.uri, track.init.filePath, false, "init segment");
      track.init.done = true;
      reportProgress();
    }
    // The remaining segments, fetched over several connections at once (see downloadParallel.ts):
    // each into a spool of its own beside the track's file, then appended in order. The file's
    // tail is always a whole segment and a spool exists only whole, so pause/resume/cancel keep
    // the exact on-disk semantics the sequential loop had.
    const spoolOf = (i: number) => `${track.filePath}.${i}.part`;
    // A fresh start (nextIndex 0) replaces whatever is on disk, exactly as the sequential loop's
    // `append: i > 0` did - and that includes the spools a crashed or failed earlier run may have
    // left: a spool is only trusted within a run (a pause/resume), never across runs, because a
    // crash mid-write can leave a truncated one behind.
    if (track.nextIndex === 0) {
      await Promise.all(track.segmentUris.map((_, i) => getPlatform().files.remove(spoolOf(i)).catch(() => {})));
    }
    const pieces: ParallelPiece[] = [];
    for (let i = track.nextIndex; i < track.segmentUris.length; i++) {
      pieces.push({
        index: i,
        path: spoolOf(i),
        fetch: async () => {
          await fetchPiece(track.segmentUris[i], spoolOf(i), false, `segment ${i + 1}/${track.segmentUris.length}`);
        },
        // Segments are a few megabytes each; two minutes is generous even on a poor line, and a
        // server that has silently stopped serving one segment is what this deadline catches.
        timeoutMs: 120_000,
      });
    }
    // A segment's byte length is known before it is stitched (the spool is complete by then), so
    // each span is recorded in the same breath as the append it describes - playback loads the
    // file in segment-sized fragments off exactly those spans (see lib/downloadSpans.ts).
    let offset = track.spans.reduce((sum, span) => sum + span.byteLength, 0);
    const { files } = getPlatform();
    await fetchPiecesInParallel({
      pieces,
      signal: controller.signal,
      appendPiece: async (piece) => {
        const spool = spoolOf(piece.index);
        const byteLength = (await files.stat(spool))?.size ?? 0;
        if (piece.index === 0) await files.rename(spool, track.filePath);
        else await appendSpool(track.filePath, spool);
        // Before the span and its checkpoint, not in onPiece after: the journal snapshot taken
        // below must never see a span the resume point does not (that is a segment fetched and
        // appended twice on resume - a stutter in the saved file).
        track.nextIndex = piece.index + 1;
        track.spans.push({ byteOffset: offset, byteLength, durationMs: track.segmentDurationMs[piece.index] ?? 0 });
        offset += byteLength;
        state.speedBytes += byteLength;
        // Exact, not throttled, and awaited: the loader validates the file against these spans
        // strictly, so the journal on disk may never lag a landed piece. A kill between an
        // append and its checkpoint is the one case where the file would hold a whole segment
        // the journal does not know - indistinguishable from a torn tail, and cleaned away.
        writeJournal(state, "downloading", true);
        await state.journalWrite;
      },
      onPiece: () => {
        reportProgress();
      },
    });
  }
  state.parts = { ...state.parts, videoSpans: tracks[0].spans, ...(tracks[1] ? { audioSpans: tracks[1].spans } : {}) };
}

/** Every media file a download writes: the main one and the parts beside it (the span arrays
 * parts also carries describe files, they are not files themselves). */
const downloadFiles = (state: { outFile: string; parts: DownloadedParts }) => [
  state.outFile,
  ...Object.values(state.parts).filter((value): value is string => typeof value === "string"),
];

// The resume journal: a small JSON beside a partial download's own file that says exactly where
// that download stopped - the link it was saving, how many bytes or segments landed, the span map
// the player will need. It is what makes a download cut by a dropped connection, a force-kill or
// an app restart *continue* instead of starting over: everything needed to pick the transfer back
// up lives on disk, not in memory. Deleted the moment a download completes; cleaned up with the
// partial files when it is cancelled or its files turn out not to back it up on load.
const JOURNAL_SUFFIX = ".download.json";

interface DownloadJournal {
  version: 1;
  /** "downloading" when the app died mid-transfer (such a journal auto-resumes at startup - that
   * is the network-came-back case); "paused" when the user stopped it or it errored (those wait
   * for a resume, which a retry or a fresh start of the same episode both are). */
  status: "downloading" | "paused";
  request: DownloadRequest;
  link: PlayerLink;
  outFile: string;
  parts: DownloadedParts;
  bytesReceived: number;
  lastPercent: number;
  durationMs?: number;
  hlsTracks?: HlsTrack[];
}

const journalPath = (outFile: string) => `${outFile}${JOURNAL_SUFFIX}`;

/** Serializes a checkpoint of `state` onto disk, behind any write still in flight so a later
 * removal can never be undone by an earlier, slower write landing after it. Piece checkpoints
 * (a stitched segment, a chunk) are forced: the loader validates a journal against the files it
 * describes exactly, so it must never lag a landed piece. Only the streamed MP4 progress path is
 * throttled - its loader takes the file's own size as the truth, so lag there is harmless. */
function writeJournal(state: DownloadState, status: DownloadJournal["status"], force = false): void {
  const now = Date.now();
  if (!force && now - (state.journalAt ?? 0) < 1500) return;
  state.journalAt = now;
  // Frozen here, at enqueue time: hlsTracks and parts are live objects the download keeps
  // mutating, and a write serialized later would capture a state that never existed at any
  // single moment (more spans than nextIndex, bytes the file has not landed).
  const text = JSON.stringify({
    version: 1,
    status,
    request: state.request,
    link: state.link,
    outFile: state.outFile,
    parts: state.parts,
    bytesReceived: state.bytesReceived,
    lastPercent: state.lastPercent,
    ...(state.durationMs !== undefined ? { durationMs: state.durationMs } : {}),
    ...(state.hlsTracks ? { hlsTracks: state.hlsTracks } : {}),
  } satisfies DownloadJournal);
  // Write-then-rename: a kill mid-writeText would leave torn JSON, and a torn journal reads as
  // "nothing to resume" - the whole partial download lost for a half-written index file.
  const write = async () => {
    const { files } = getPlatform();
    const temp = `${journalPath(state.outFile)}.tmp`;
    await files.writeText(temp, text).catch(() => undefined);
    await files.rename(temp, journalPath(state.outFile)).catch(() => undefined);
  };
  state.journalWrite = (state.journalWrite ?? Promise.resolve()).then(write, write);
}

/** Removes the journal, ordered behind any write still in flight. */
function removeJournal(state: DownloadState): Promise<void> {
  state.journalWrite = (state.journalWrite ?? Promise.resolve())
    .then(() => getPlatform().files.remove(journalPath(state.outFile)).catch(() => undefined));
  return state.journalWrite;
}

/** The transient spools a partial fetch can leave next to `filePath`: the buffered path's plain
 * "<file>.part", and the per-piece spools of a parallel or chunked run ("<file>.<index>.part").
 * Found by listing the file's own directory rather than by counting: the count is only known
 * while the download runs, but a cancelled download's spools have to be found from the row
 * alone. */
async function spoolFilesOf(filePath: string): Promise<string[]> {
  const { files } = getPlatform();
  const dir = dirnameOf(files.join, filePath);
  const base = basenameOf(filePath);
  let entries: string[] = [];
  try {
    entries = await files.list(dir);
  } catch {
    return [`${filePath}.part`];
  }
  return entries
    .filter((name) => name === `${base}.part` || name === `${base}${JOURNAL_SUFFIX}` || name === `${base}${JOURNAL_SUFFIX}.tmp` || /^.+\.\d+\.part$/.test(name) && name.startsWith(`${base}.`))
    .map((name) => files.join(dir, name));
}

/** The directory part of `path` under the platform's own join ("" when none). */
function dirnameOf(join: (...parts: string[]) => string, path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const cut = normalized.lastIndexOf("/");
  return cut <= 0 ? (cut === 0 ? "/" : "") : join(normalized.slice(0, cut));
}

/** The final path segment of `path`. */
function basenameOf(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** downloadFiles plus every spool beside them: everything that should be gone when a download
 * is cancelled or deleted, but nothing whose absence means a broken file. */
async function downloadFilesAndSpools(state: { outFile: string; parts: DownloadedParts }): Promise<string[]> {
  const named = downloadFiles(state);
  const spools = await Promise.all(named.map(spoolFilesOf));
  return [...named, ...spools.flat()];
}

/** A plain progressive download (DIRECT_MP4), resumed via an HTTP Range request when
 * `state.bytesReceived > 0`. If the server doesn't actually honor the range (some don't, and just
 * send the whole file back with a 200 instead of a 206 Partial Content), this falls back to
 * restarting the file from scratch rather than corrupting it by appending a *second* full copy
 * onto what's already there.
 *
 * When the server advertises byte ranges and a size, the remainder is instead split into ranges
 * and fetched over several connections at once (see downloadParallel.ts) - the download
 * accelerator technique: the same bytes, but each chunk's round-trip latency overlaps the
 * others' instead of queueing behind it. A server that stops honouring ranges partway (a chunk
 * answered 200 instead of 206) falls back to the single connection, which resumes from however
 * far the stitched chunks got - the download continues rather than failing. */
async function downloadDirect(state: DownloadState, onProgress: ProgressReporter): Promise<void> {
  const { link, controller } = state;
  const baseHeaders = link.headers ?? {};
  /** The classic path: one connection, resuming by Range like the app always did. `resuming` is
   * read at call time, not captured above: after a chunked run falls back mid-download, the
   * stitched chunks have already advanced bytesReceived, and the fallback must resume from
   * there - a stale false would restart the file from byte 0 and corrupt it. */
  const singleConnection = async () => {
    const resuming = state.bytesReceived > 0;
    const headers = { ...baseHeaders, ...(resuming ? { Range: `bytes=${state.bytesReceived}-` } : {}) };
    let rangeHonored = false;
    // This invocation's received-so-far, for the speed readout's delta between ticks.
    const counter = { lastReceived: 0 };
    let base = 0;
    await getPlatform().downloads.fetchToFile({
      url: link.url,
      headers,
      filePath: state.outFile,
      append: (response) => {
        rangeHonored = response.status === 206;
        if (resuming && !rangeHonored) state.bytesReceived = 0;
        base = state.bytesReceived;
        return resuming && rangeHonored;
      },
      signal: controller.signal,
      onProgress: (received, contentLength) => {
        const justLanded = received - counter.lastReceived;
        counter.lastReceived = received;
        state.bytesReceived = base + received;
        const total = rangeHonored ? base + (contentLength ?? 0) : (contentLength ?? 0);
        if (total > 0) onProgress(Math.round((state.bytesReceived / total) * 100), justLanded > 0 ? justLanded : undefined);
        writeJournal(state, "downloading");
      },
    });
  };
  if (connectionLimit() <= 1) return singleConnection();

  // Probe with HEAD - a GET probe on a server that ignores Range would download the whole file
  // into memory before this code ever got to decide. HEAD has no body; a server that answers it
  // without a size, or without advertising ranges, simply keeps the single connection (today's
  // behaviour) rather than risking a wrong split.
  let totalBytes: number | null = null;
  try {
    const probe = await getPlatform().http.request({ url: link.url, method: "HEAD", headers: baseHeaders, signal: controller.signal });
    if (probe.status >= 200 && probe.status < 300) {
      const acceptRanges = (probe.headers["accept-ranges"]?.[0] ?? "").toLowerCase();
      const length = Number(probe.headers["content-length"]?.[0] ?? "");
      if (acceptRanges.includes("bytes") && Number.isFinite(length) && length > 0) totalBytes = length;
    }
  } catch {
    totalBytes = null;
  }
  const remaining = totalBytes === null ? 0 : totalBytes - state.bytesReceived;
  if (totalBytes === null || remaining < CHUNK_MIN_BYTES) return singleConnection();

  // 8 MiB chunks: small enough that a pause or cancel never discards much, large enough that
  // per-request overhead stays negligible. Never more than 64 chunks, whatever the size.
  const chunkSize = Math.max(CHUNK_MIN_BYTES, Math.ceil(remaining / 64));
  const chunkCount = Math.ceil(remaining / chunkSize);
  const startBytes = state.bytesReceived;
  const { files } = getPlatform();
  const spoolOf = (i: number) => `${state.outFile}.${i}.part`;
  const pieces: ParallelPiece[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = startBytes + i * chunkSize;
    const end = Math.min(totalBytes! - 1, start + chunkSize - 1);
    pieces.push({
      index: i,
      path: spoolOf(i),
      fetch: async () => {
        // The response's own status is the verdict: only a 206's bytes count, so a server that
        // answers a range request with the whole file (200) cannot corrupt the download - the
        // spool is discarded and the run falls back to one connection (caught below).
        const result = await getPlatform().downloads.fetchToFile({
          url: link.url,
          headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
          filePath: spoolOf(i),
          append: false,
          buffered: true,
          signal: controller.signal,
        });
        if (result.status !== 206) throw new Error(`the server stopped honouring ranges (HTTP ${result.status})`);
      },
      // A chunk can be huge (a multi-gigabyte file over up to 8 connections), so its deadline is
      // its byte span at a floor rate of 200 KB/s - clamped to [2, 10] minutes so a slow line
      // with a huge chunk still gets its time, and a server that stopped serving never hangs it.
      timeoutMs: Math.min(600_000, Math.max(120_000, Math.round((end - start + 1) / 200_000 * 1000))),
    });
  }
  // A fresh start discards any spools an earlier failed run left (a spool is only trusted within
  // a run; see downloadParallel.ts); a resume keeps whole ones and fetches only the rest. Both
  // read bytesReceived as it is now - this function can also be reached as the fallback of a
  // chunked run that already stitched some chunks.
  const fresh = state.bytesReceived === 0;
  if (fresh) await Promise.all(pieces.map((piece) => files.remove(piece.path).catch(() => {})));
  try {
    await fetchPiecesInParallel({
      pieces,
      signal: controller.signal,
      appendPiece: async (piece) => {
        const byteLength = (await files.stat(piece.path))?.size ?? 0;
        if (piece.index === 0 && fresh) await files.rename(piece.path, state.outFile);
        else await appendSpool(state.outFile, piece.path);
        state.bytesReceived += byteLength;
        onProgress(Math.round((state.bytesReceived / totalBytes!) * 100), byteLength);
        writeJournal(state, "downloading", true);
        await state.journalWrite;
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    // Ranges stopped being honoured (or a chunk failed): continue over one connection from
    // wherever the stitched chunks got to. An abort is the pause/cancel itself, not a failure.
    logger.info("download", `${jobLabel(state.request)}: chunked transfer fell back to one connection (${error instanceof Error ? error.message : String(error)})`);
    await Promise.all(pieces.map((piece) => files.remove(piece.path).catch(() => {})));
    return singleConnection();
  }
}

/** 8 MiB - the smallest chunk worth giving a connection of its own. */
const CHUNK_MIN_BYTES = 8 * 1024 * 1024;

/** A file-name-safe tag for a track: its language, else its label. */
function subtitleTag(track: { label?: string | null; language?: string | null }): string {
  const raw = (track.language || track.label || "sub").toLowerCase();
  return raw.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "sub";
}

/**
 * Every subtitle track of the episode, saved beside the video as WebVTT - the one format the
 * player's <track> reads, so nothing needs converting at playback. Best-effort: a track that fails
 * leaves the episode downloaded without it, and is named in the log.
 */
async function downloadSubtitles(state: DownloadState): Promise<DownloadedSubtitle[]> {
  const tracks = (state.link.subtitles ?? []).filter((track, index, all) => track.url && all.findIndex((other) => other.url === track.url) === index);
  if (tracks.length === 0) return [];
  const { files } = getPlatform();
  const base = state.outFile.replace(/\.[^./\\]+$/, "");
  const label = jobLabel(state.request);
  const saved: DownloadedSubtitle[] = [];
  for (const [index, track] of tracks.entries()) {
    const name = track.label ?? track.language ?? `#${index + 1}`;
    try {
      const text = await fetchText(track.url, track.headers ?? state.link.headers, state.controller.signal);
      // Read by what it holds, the way the player reads it.
      const vtt = subtitleTextToVtt(text);
      if (!vtt) throw new Error("not a subtitle file");
      const filePath = `${base}.${index + 1}.${subtitleTag(track)}.vtt`;
      await files.writeText(filePath, vtt);
      saved.push({ filePath, label: name, language: track.language ?? null });
    } catch (error) {
      if (isAbortError(error)) throw error;
      logger.warn("download", `${label}: subtitle "${name}" not saved: ${errorText(error)}`);
    }
  }
  if (saved.length > 0) logger.info("download", `${label}: ${saved.length}/${tracks.length} subtitle track(s) saved`);
  return saved;
}

/** Everything a downloaded episode's title page needs to still work offline: the episode row
 * itself, plus (best-effort - a hiccup here shouldn't fail a download that otherwise completed
 * fine) a snapshot of the anime's own detail and its playback groups, for whenever the source
 * itself isn't reachable later (see sources.ts's own fallback-to-cache). */
async function cacheForOffline(state: DownloadState, subtitles: DownloadedSubtitle[]): Promise<void> {
  const { sourceId, animeId, groupId, episodeId, episodeNumber, episodeLabel } = state.request;
  try {
    const fileSizeBytes = await downloadedSize(state);
    if (fileSizeBytes === null) throw new Error("downloaded file is missing");
    await recordDownloadedEpisode({ sourceId, animeId, groupId, episodeId, episodeNumber, episodeLabel, filePath: state.outFile, fileSizeBytes, durationMs: state.durationMs ?? null, quality: state.link.quality ?? null, subtitles, parts: state.parts });
    const [anime, groups] = await Promise.all([state.runtime.getById(sourceId, animeId), state.runtime.getPlaybackGroups(sourceId, animeId)]);
    await cacheAnime(sourceId, animeId, anime);
    await cachePlaybackGroups(sourceId, animeId, groups);
  } catch {
    // Downloaded fine either way - offline browsing for this title just won't have a description/
    // episode list ready until the next successful (online) visit happens to cache it instead.
  }
}

const removeQuietly = (filePath: string) => getPlatform().files.remove(filePath).catch(() => {});
const removeDownloadFiles = async (state: { outFile: string; parts: DownloadedParts }) =>
  Promise.all((await downloadFilesAndSpools(state)).map(removeQuietly));

/** The bytes on disk across every file of a download; null when one of them is missing. */
async function downloadedSize(state: { outFile: string; parts: DownloadedParts }): Promise<number | null> {
  const stats = await Promise.all(downloadFiles(state).map((filePath) => getPlatform().files.stat(filePath)));
  return stats.every(Boolean) ? stats.reduce((sum, stat) => sum + stat!.size, 0) : null;
}

// At most this many transfers actually run at once - queuing the rest instead of firing off
// everything a user selects at once keeps a "download all 10" from saturating bandwidth/disk I/O
// (and hammering the source with that many simultaneous getPlayerLinks + segment requests) the
// same way one download at a time never did.
// How many is Settings > Network's "Parallel downloads" (core/networkConfig.ts), 2 by default.

// A queued job is either a fresh download (still needs its link resolved - that happens lazily,
// right when it's actually dequeued, not up front for the whole batch at once) or a paused one
// waiting for a slot to resume into - both go through the same slot-limited pipe.
// Both are known by downloadKeyId, never the bare episode id.
type QueuedJob = { kind: "start"; request: DownloadRequest } | { kind: "resume"; key: string };

function jobKey(job: QueuedJob): string {
  return job.kind === "start" ? downloadKeyId(job.request) : job.key;
}

/** The auto-retry's waits (see runDownload's catch) - mutable so the tests can shrink them. */
export const autoRetry: { delaysMs: number[] } = { delaysMs: [15_000, 30_000, 60_000] };

/** How a download is named in the log: which title and episode, not its opaque ids. */
function jobLabel(request: DownloadRequest): string {
  return `${request.sourceId} "${request.animeTitle}" ${request.episodeLabel}`;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The episode-download part of `window.hibiki`. Progress (including the final
 * done/error/paused/cancelled) goes out as `downloads:progress` events. */
export function createDownloadsApi(runtime: ExtensionRuntime): Omit<HibikiApi["downloads"], "onProgress"> {
  // By downloadKeyId.
  const downloads = new Map<string, DownloadState>();
  let activeCount = 0;
  const jobQueue: QueuedJob[] = [];
  const send = (progress: DownloadProgress) => getPlatform().events.emit(IPC.downloadsProgress, progress);

  // A transient failure retries on its own: three waits, growing, then the error chip is the
  // truth. A rate-limited source (HTTP 429) clears well inside the second wait in practice; a
  // brief network blip inside the first. Content errors (a 403, a broken playlist) are not
  // transient - they wait for the retry button like always.
  // Exported mutable on purpose: the tests shrink the waits to milliseconds.
  const isTransientDownloadError = (text: string) =>
    /HTTP 429|HTTP 5\d\d/.test(text) || /ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|fetch failed|network/i.test(text);

  async function runDownload(state: DownloadState): Promise<void> {
    const key = downloadKeyId(state.request);
    const at = downloadKeyOf(state.request);
    const label = jobLabel(state.request);
    const startedAt = Date.now();
    state.running = true;
    state.errored = false;
    const resuming = state.hlsTracks?.some((track) => track.nextIndex > 0 || track.init?.done) || state.bytesReceived > 0;
    logger.info("download", `${label}: ${resuming ? `resumed at ${state.lastPercent}%` : "started"} (${state.link.type}, ${state.link.quality ?? "?"}, ${state.link.playerName ?? "?"})`);
    try {
      send({ ...at, status: "downloading", percent: state.lastPercent });
      // justLanded, when given, is bytes that landed since the previous tick - counted into the
      // speed window here so every path that knows its bytes (a stitched piece, a streamed
      // chunk) feeds the readout, and the ones that don't simply report position alone.
      const onProgress = (percent: number, justLanded?: number) => {
        state.lastPercent = percent;
        if (percent > (state.errorPercent ?? -1)) {
          state.retryCount = 0;
          state.errorPercent = percent;
        }
        send({ ...at, status: "downloading", percent, speedBytesPerSecond: speedOf(state, justLanded) });
      };
      if (state.link.type === "DIRECT_HLS") await downloadHls(state, onProgress);
      else await downloadDirect(state, onProgress);

      const subtitles = await downloadSubtitles(state);
      downloads.delete(key);
      await removeJournal(state);
      await cacheForOffline(state, subtitles);
      const size = (await downloadedSize(state)) ?? 0;
      logger.info("download", `${label}: done in ${Math.round((Date.now() - startedAt) / 1000)}s, ${(size / 1024 / 1024).toFixed(1)} MB`);
      send({ ...at, status: "done", filePath: state.outFile });
    } catch (err) {
      if (!isAbortError(err)) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn("download", `${label}: failed at ${state.lastPercent}%: ${message}`);
        // The entry stays: its partial file and resume point survive the failure, so the retry
        // button (a fresh start of the same episode, see start) picks the transfer back up from
        // where it stopped rather than throwing away what already landed. The journal says
        // "paused" so a restart after the failure doesn't auto-resume what the user hasn't asked
        // for again - the error chip's retry is exactly that ask.
        state.errored = true;
        state.errorPercent = state.lastPercent;
        writeJournal(state, "paused", true);
        // A transient failure tries again on its own, growing waits between; the error the chip
        // shows says so. A manual retry in the meantime simply wins the race - the timer's own
        // attempt stands down for the running flag, and a completed or cancelled entry for its
        // absence from the map.
        const attempt = state.retryCount ?? 0;
        if (attempt < autoRetry.delaysMs.length && isTransientDownloadError(message)) {
          const delayMs = autoRetry.delaysMs[attempt];
          state.retryCount = attempt + 1;
          send({ ...at, status: "error", message: `${message} (retrying in ${Math.round(delayMs / 1000)}s)`, percent: state.lastPercent });
          setTimeout(() => {
            if (state.cancelled || state.running || !state.errored || !downloads.has(key)) return;
            jobQueue.push({ kind: "resume", key });
            pumpQueue();
          }, delayMs);
          return;
        }
        send({ ...at, status: "error", message, percent: state.lastPercent });
        return;
      }
      if (state.cancelled) {
        downloads.delete(key);
        // A half-written file left behind by a cancelled download isn't useful to anyone - clean it
        // up rather than leaving a truncated video sitting in the downloads folder.
        await removeDownloadFiles(state);
        logger.info("download", `${label}: cancelled at ${state.lastPercent}%`);
        send({ ...at, status: "cancelled" });
      } else {
        logger.info("download", `${label}: paused at ${state.lastPercent}%`);
        writeJournal(state, "paused", true);
        // Just paused - the entry (and the partial file on disk) stays put for resume to continue.
        // `percent: state.lastPercent` so the chip keeps showing where it actually left off instead
        // of resetting to 0 (DownloadProgress.percent just wouldn't be there at all otherwise).
        send({ ...at, status: "paused", percent: state.lastPercent });
      }
    } finally {
      state.running = false;
    }
  }

  async function resolveAndRunDownload(request: DownloadRequest): Promise<void> {
    // Wrapped in its own try/catch (distinct from runDownload's) since this part - resolving the
    // link, making the anime's folder - has no AbortController/state of its own yet to report
    // through consistently, and this now runs from inside pumpQueue's fire-and-forget dispatch,
    // where an uncaught rejection here would otherwise surface as an unhandled promise rejection
    // instead of a normal "error" status on the episode's own card.
    try {
      const links = await runtime.getPlayerLinks(request.sourceId, request.animeId, request.groupId, request.episodeId);
      const link = selectPlayerLink(links, request.quality, request.playerName);
      if (!link || link.type === "EMBED" || link.type === "DIRECT_DASH" || (link.audioUrl && link.type !== "DIRECT_HLS")) {
        const why = !link ? `no link among ${links.length}` : link.audioUrl && link.type !== "DIRECT_HLS" ? `separate audio beside ${link.type}` : link.type;
        logger.info("download", `${jobLabel(request)}: can't be downloaded (${why})`);
        send({ ...downloadKeyOf(request), status: "unsupported" });
        return;
      }

      const { files, paths } = getPlatform();
      const animeDir = files.join(paths.downloads, sanitizeFilename(request.animeTitle));
      await files.mkdir(animeDir);
      const ext = link.type === "DIRECT_MP4" ? "mp4" : "ts";
      const outFile = files.join(animeDir, `${sanitizeFilename(request.episodeLabel)}.${ext}`);

      const state: DownloadState = { request, runtime, link, outFile, controller: new AbortController(), cancelled: false, running: false, parts: {}, bytesReceived: 0, lastPercent: 0, speedBytes: 0, speedWindow: [] };
      downloads.set(downloadKeyId(request), state);
      writeJournal(state, "downloading", true);
      await runDownload(state);
    } catch (err) {
      logger.warn("download", `${jobLabel(request)}: could not start: ${errorText(err)}`);
      send({ ...downloadKeyOf(request), status: "error", message: errorText(err) });
    } finally {
      starting.delete(downloadKeyId(request));
    }
  }

  // Starts whose link is still resolving: the entry does not exist yet, and the job has already
  // left the queue, so this is the only place a second start() for the same episode can be seen.
  const starting = new Set<string>();

  function pumpQueue(): void {
    while (activeCount < getNetworkConfig().maxDownloads && jobQueue.length > 0) {
      const job = jobQueue.shift()!;
      activeCount++;
      const settle = () => {
        activeCount--;
        pumpQueue();
      };
      if (job.kind === "start") {
        void resolveAndRunDownload(job.request).finally(settle);
      } else {
        const state = downloads.get(job.key);
        if (!state) {
          settle();
          continue;
        }
        state.controller = new AbortController();
        void runDownload(state).finally(settle);
      }
    }
  }
  // A higher limit starts queued downloads right away instead of at the next finished one.
  onNetworkConfigChange(() => pumpQueue());

  /** Turns a journal read back from disk into a live entry - or null when the files beside it
   * don't back it up (a journal is only a claim: the bytes on disk are the truth it's checked
   * against). For a progressive file, everything on it is bytes that really landed, so its size
   * is the resume point. For an HLS track, the file's tail must land exactly on the last
   * recorded span: a kill mid-append leaves a partial segment back there that nothing can
   * truncate away, so that whole download restarts clean instead of resuming onto a corrupt
   * tail. */
  const journalToState = async (journal: DownloadJournal): Promise<DownloadState | null> => {
    const { files } = getPlatform();
    const stat = await files.stat(journal.outFile).catch(() => null);
    if (!stat) return null;
    let bytesReceived = journal.bytesReceived;
    if (journal.hlsTracks) {
      for (const track of journal.hlsTracks) {
        const trackStat = await files.stat(track.filePath).catch(() => null);
        if (!trackStat) return null;
        const spanBytes = track.spans.reduce((sum, span) => sum + span.byteLength, 0);
        if (trackStat.size < spanBytes) return null;
        // A tail past the last recorded span: a kill between an append and its checkpoint, or
        // mid-append itself. Either way the bytes past the span map are not part of any segment
        // the player can load - cut back to the boundary (the piece is fetched again). A journal
        // ahead of its file is something else entirely and never resumed.
        if (trackStat.size > spanBytes) {
          if (!files.truncate) return null;
          await files.truncate(track.filePath, spanBytes).catch(() => null);
        }
        if (track.init?.done && !(await files.exists(track.init.filePath).catch(() => false))) return null;
      }
    } else {
      bytesReceived = stat.size;
    }
    return {
      request: journal.request, runtime, link: journal.link, outFile: journal.outFile,
      controller: new AbortController(), cancelled: false, running: false,
      parts: journal.parts, bytesReceived, lastPercent: journal.lastPercent,
      speedBytes: 0, speedWindow: [],
      ...(journal.hlsTracks ? { hlsTracks: journal.hlsTracks } : {}),
      ...(journal.durationMs !== undefined ? { durationMs: journal.durationMs } : {}),
    };
  };

  /** What a previous run left half-finished: every journal under the downloads directory, each
   * checked against its files and turned back into an entry the resume path already knows how to
   * continue. A journal that says the download was mid-flight queues it right back up - that is
   * the "connection came back" case - while one that says paused waits for the user exactly where
   * they left it. A journal whose files don't back it up takes those files with it on the way out,
   * so nothing half-alive lingers. */
  const loadJournals = async (): Promise<void> => {
    const { files, paths } = getPlatform();
    let titleDirs: string[] = [];
    try {
      titleDirs = await files.list(paths.downloads);
    } catch {
      return;
    }
    for (const dir of titleDirs) {
      const full = files.join(paths.downloads, dir);
      let names: string[] = [];
      try {
        names = await files.list(full);
      } catch {
        continue;
      }
      for (const name of names.filter((n) => n.endsWith(JOURNAL_SUFFIX))) {
        const journalFile = files.join(full, name);
        let journal: DownloadJournal | null = null;
        try {
          journal = JSON.parse(await files.readText(journalFile)) as DownloadJournal;
        } catch {
          journal = null;
        }
        if (!journal || journal.version !== 1 || !journal.outFile || !journal.link || !journal.request) {
          await removeQuietly(journalFile);
          continue;
        }
        const key = downloadKeyId(journal.request);
        if (downloads.has(key) || jobQueue.some((j) => jobKey(j) === key)) continue;
        const state = await journalToState(journal);
        if (!state) {
          await removeDownloadFiles({ outFile: journal.outFile, parts: journal.parts });
          continue;
        }
        // The spools a killed run leaves behind are not trusted across runs: one mid-write at
        // the kill is torn, and stitching it would corrupt the file. They are only ever a cache
        // ahead of the stitch point - removed here, every pending piece fetched whole again.
        const spooled = await Promise.all((state.hlsTracks ?? []).map((track) => spoolFilesOf(track.filePath)));
        await Promise.all(spooled.flat().map(removeQuietly));
        downloads.set(key, state);
        logger.info("download", `${jobLabel(journal.request)}: recovered at ${state.lastPercent}% after the app stopped`);
        const at = downloadKeyOf(journal.request);
        if (journal.status === "downloading") jobQueue.push({ kind: "resume", key });
        send({ ...at, status: journal.status === "downloading" ? "queued" : "paused", percent: state.lastPercent });
      }
    }
    pumpQueue();
  };
  void loadJournals();

  return {
    // Resolves as soon as the job is queued - a download can run for a while (potentially hundreds
    // of HLS segment requests), and the renderer only needs this call to *start* the job, not block
    // on its completion.
    async start(request: DownloadRequest): Promise<void> {
      const key = downloadKeyId(request);
      const existing = downloads.get(key);
      if (jobQueue.some((j) => jobKey(j) === key)) return;
      // The same episode again - a paused download's tile, or the retry on an error chip (the
      // renderer's retry calls start): whatever of it already landed stays, and the transfer
      // continues from its resume point rather than discarding the partial file.
      if (existing && !existing.running) {
        jobQueue.push({ kind: "resume", key });
        send({ ...downloadKeyOf(existing.request), status: "queued", percent: existing.lastPercent });
        pumpQueue();
        return;
      }
      // The gap between "start" leaving the queue and its entry existing is async (the link
      // resolves first), so a second start() for the same episode in that window used to pass
      // both checks below and run a second, concurrent resolve-and-run - the second's fresh
      // start cleanup then removed the first's in-flight spools (seen live: ENOENT on piece 0's
      // rename). The claim closes the window.
      if (existing || starting.has(key)) return;
      starting.add(key);
      jobQueue.push({ kind: "start", request });
      send({ ...downloadKeyOf(request), status: "queued" });
      pumpQueue();
    },

    async pause(sourceId: string, animeId: string, episodeId: string): Promise<void> {
      // Aborting is what actually stops the in-flight request - `runDownload`'s catch block sees
      // that abort, notices `cancelled` is still false, and reports "paused" instead of tearing the
      // entry down, leaving it ready to resume into later. The freed slot (via the `.finally` in
      // pumpQueue, once the abort actually unwinds runDownload) lets the next queued job start.
      downloads.get(downloadKeyId({ sourceId, animeId, episodeId }))?.controller.abort();
    },

    async resume(sourceId: string, animeId: string, episodeId: string): Promise<void> {
      const key = downloadKeyId({ sourceId, animeId, episodeId });
      const state = downloads.get(key);
      if (!state || state.running || jobQueue.some((j) => jobKey(j) === key)) return;
      jobQueue.push({ kind: "resume", key });
      send({ sourceId, animeId, episodeId, status: "queued", percent: state.lastPercent });
      pumpQueue();
    },

    async cancel(sourceId: string, animeId: string, episodeId: string): Promise<void> {
      const key = downloadKeyId({ sourceId, animeId, episodeId });
      // Still just waiting in line, never actually started - nothing for an abort to interrupt, so
      // this is the one case cancel doesn't go through runDownload's own cleanup path at all.
      const queuedIndex = jobQueue.findIndex((j) => jobKey(j) === key);
      if (queuedIndex !== -1) {
        jobQueue.splice(queuedIndex, 1);
        const state = downloads.get(key);
        downloads.delete(key);
        if (state) await removeDownloadFiles(state);
        send({ sourceId, animeId, episodeId, status: "cancelled" });
        return;
      }
      const state = downloads.get(key);
      if (!state) return;
      state.cancelled = true;
      if (state.running) {
        // The abort below is what triggers the actual cleanup, via runDownload's catch block.
        state.controller.abort();
        return;
      }
      // Nothing's in flight (the download is currently paused) - there's no fetch for abort() to
      // interrupt, and so nothing that would otherwise reach runDownload's catch block to do the
      // cleanup. Do it here instead.
      downloads.delete(key);
      await removeDownloadFiles(state);
      send({ sourceId, animeId, episodeId, status: "cancelled" });
    },

    list: () => listDownloadedEpisodes(),

    async active(): Promise<ActiveDownload[]> {
      const entry = (request: DownloadRequest, status: ActiveDownload["status"], percent: number): ActiveDownload => ({
        ...downloadKeyOf(request),
        groupId: request.groupId,
        episodeNumber: request.episodeNumber,
        animeTitle: request.animeTitle,
        episodeLabel: request.episodeLabel,
        quality: request.quality ?? null,
        playerName: request.playerName ?? null,
        status,
        percent,
      });
      const waiting = new Set(jobQueue.map(jobKey));
      // Started (running or paused) first, in the order they were asked for, then those not begun.
      const started = [...downloads]
        .filter(([, state]) => !state.errored)
        .map(([key, state]) =>
          entry(state.request, state.running ? "downloading" : waiting.has(key) ? "queued" : "paused", state.lastPercent));
      const notBegun = jobQueue.flatMap((job) => (job.kind === "start" ? [entry(job.request, "queued", 0)] : []));
      return [...started, ...notBegun];
    },
    getForEpisode: (sourceId: string, animeId: string, episodeId: string) => getDownloadedEpisode(sourceId, animeId, episodeId),

    async remove(sourceId: string, animeId: string, episodeId: string): Promise<void> {
      const row = await getDownloadedEpisode(sourceId, animeId, episodeId);
      // Always: the row must go even when the file it pointed at already has - getDownloadedEpisode
      // answers null for a missing file, and leaving the stale row behind would keep a download
      // listed that no longer plays.
      await deleteDownloadedEpisodeRow(sourceId, animeId, episodeId);
      if (row) {
        await removeDownloadFiles({ outFile: row.filePath, parts: row.parts });
        await Promise.all(row.subtitles.map((subtitle) => removeQuietly(subtitle.filePath)));
      }
    },
  };
}
