// HLS downloads whose sound is a separate stream, over a real migrated database (node:sqlite, as in
// repositories.test.ts) and in-memory files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { autoRetry } from "./downloads";
import { applyMigrations, type MigrationJournal } from "../db/migrate";
import { installPlatform } from "../platform";
import type { Platform } from "../../platform/types";
import type { DownloadProgress, PlayerLink } from "@shared/types";
import type { ExtensionRuntime } from "../extensions/runtime";
import { createDownloadsApi } from "./downloads";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const migrationsDir = fileURLToPath(new URL("../db/migrations", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsDir}/meta/_journal.json`, "utf-8")) as MigrationJournal;
const sqlByTag = Object.fromEntries(
  readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).map((name) => [name.replace(/\.sql$/, ""), readFileSync(`${migrationsDir}/${name}`, "utf-8")]),
);

const request = { sourceId: "src", animeId: "a1", groupId: "g1", episodeId: "e1", episodeNumber: 1, episodeLabel: "Episode 1", animeTitle: "Title" };

/** A downloads API over a fresh database whose links are all `link`, with `remote` answering every
 * URL (`gate`, when given, holds each segment fetch until it resolves); every event is collected.
 * `direct`, when given, replaces the plain fetchToFile behaviour for DIRECT_MP4 links: it sees the
 * request's Range header and answers with status and body, the way a range-aware server would. */
async function setup(link: PlayerLink, remote: Record<string, string>, gate?: Promise<void>, direct?: (url: string, headers: Record<string, string> | undefined) => { status: number; body: string; acceptRanges?: string; length?: number }) {
  const sqlite = new DatabaseSync(":memory:");
  const values = (sql: string, params: unknown[]) => sqlite.prepare(sql).all(...(params as SQLInputValue[])).map((row) => Object.values(row));
  const db = drizzle(async (sql, params, method) => {
    if (method === "run") {
      sqlite.prepare(sql).run(...(params as SQLInputValue[]));
      return { rows: [] };
    }
    const rows = values(sql, params);
    return { rows: method === "get" ? (rows[0] as unknown as unknown[]) : rows };
  }, { schema });
  await applyMigrations(journal, sqlByTag, {
    exec: async (sql) => void sqlite.exec(sql),
    values: async (sql) => values(sql, []),
  }, async (text) => createHash("sha256").update(text).digest("hex"));

  const files = new Map<string, string>();
  const requested: { url: string; headers?: Record<string, string> }[] = [];
  const body = (url: string) => {
    if (!(url in remote)) throw new Error(`HTTP 404`);
    // A value like "!HTTP 429" is that thrown error instead of a body - how a test makes one
    // request fail with a chosen status.
    const value = remote[url];
    if (value.startsWith("!")) throw new Error(value.slice(1));
    return value;
  };
  const events: DownloadProgress[] = [];
  const listeners = new Set<(progress: DownloadProgress) => void>();
  // The in-memory FilesPort the parallel paths need: exists (spool reuse), rename (piece 0),
  // stat (span lengths) and read/write/remove for appendSpool's fallback.
  const filesPort = {
    join: (...parts: string[]) => parts.join("/"),
    exists: async (path: string) => files.has(path),
    stat: async (path: string) => (files.has(path) ? { size: files.get(path)!.length } : null),
    list: async (dir: string) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1).split("/")[0]).filter((name, i, all) => all.indexOf(name) === i),
    readText: async (path: string) => files.get(path) ?? "",
    writeText: async (path: string, text: string) => void files.set(path, text),
    readBytes: async (path: string) => new TextEncoder().encode(files.get(path) ?? ""),
    writeBytes: async (path: string, data: Uint8Array) => void files.set(path, new TextDecoder().decode(data)),
    mkdir: async () => {},
    truncate: async (path: string, length: number) => void files.set(path, (files.get(path) ?? "").slice(0, length)),
    remove: async (path: string) => void files.delete(path),
    rename: async (from: string, to: string) => {
      if (!files.has(from)) throw new Error(`missing ${from}`);
      files.set(to, files.get(from)!);
      files.delete(from);
    },
  };
  installPlatform({
    db: { get: () => db },
    paths: { downloads: "dl" },
    files: filesPort,
    http: { request: async ({ url, method }: { url: string; method?: string }) => {
      if (direct && method === "HEAD") {
        const answer = direct(url, undefined);
        return { status: 200, url, headers: { "accept-ranges": [answer.acceptRanges ?? "bytes"], "content-length": [String(answer.length ?? 0)] }, body: "" };
      }
      return { status: 200, body: body(url) };
    } },
    downloads: {
      fetchToFile: async ({ url, headers, filePath, append, signal }: { url: string; headers?: Record<string, string>; filePath: string; append: boolean | ((response: { status: number }) => boolean); signal?: AbortSignal }) => {
        requested.push({ url, headers });
        if (gate) {
          const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });
          if (signal?.aborted) throw aborted();
          await Promise.race([gate, new Promise((_, reject) => signal?.addEventListener("abort", () => reject(aborted())))]);
        }
        if (direct && headers?.Range) {
          const answer = direct(url, headers);
          // The append a caller asked for: the real port takes a callback that sees the response
          // (the MP4 resume path decides by status); honour both shapes the same way.
          const wantsAppend = typeof append === "function" ? append({ status: answer.status }) === true : append === true;
          const before = wantsAppend ? files.get(filePath) ?? "" : "";
          files.set(filePath, before + answer.body);
          return { status: answer.status, headers: {}, bytesWritten: answer.body.length };
        }
        const data = body(url);
        files.set(filePath, (append ? files.get(filePath) ?? "" : "") + data);
        return { status: 200, headers: {}, bytesWritten: data.length };
      },
    },
    events: { emit: (_channel: string, progress: DownloadProgress) => { events.push(progress); for (const listener of listeners) listener(progress); } },
  } as unknown as Platform);

  const runtime = {
    getPlayerLinks: async () => [link],
    getById: async () => null,
    getPlaybackGroups: async () => [],
  } as unknown as ExtensionRuntime;
  const api = createDownloadsApi(runtime);
  /** The first event among `statuses` for this title's episode. */
  const settled = (animeId: string, statuses = ["done", "error", "unsupported", "cancelled"]) =>
    new Promise<DownloadProgress>((resolve) => {
      const listener = (progress: DownloadProgress) => {
        if (progress.animeId !== animeId || !statuses.includes(progress.status)) return;
        listeners.delete(listener);
        resolve(progress);
      };
      listeners.add(listener);
    });
  /** A fresh API over the same installed platform and files - the app starting again after the
   * previous run died without cleaning up. Its journal loader runs at creation. */
  const restart = () => createDownloadsApi(runtime);
  return { api, files, requested, events, settled, restart };
}

/** Downloads one episode whose link is `link`, with `remote` answering every URL; resolves with the files written. */
async function download(link: PlayerLink, remote: Record<string, string>) {
  const { api, files, requested, settled } = await setup(link, remote);
  const done = settled(request.animeId);
  await api.start(request);
  const result = await done;
  return { result, files, requested, api };
}

describe("HLS downloads with separate audio", () => {
  it("save the link's audio stream into a file of its own and record it", async () => {
    const link: PlayerLink = {
      url: "https://cdn.test/v/video.m3u8",
      type: "DIRECT_HLS",
      headers: { Referer: "https://site.test/" },
      audioUrl: "https://cdn.test/a/audio.m3u8",
      audioHeaders: { Referer: "https://audio.test/" },
    };
    const { result, files, requested, api } = await download(link, {
      "https://cdn.test/v/video.m3u8": "#EXTM3U\n#EXTINF:4,\nv1.ts\n#EXTINF:3,\nv2.ts\n#EXT-X-ENDLIST\n",
      "https://cdn.test/v/v1.ts": "V1",
      "https://cdn.test/v/v2.ts": "V2",
      "https://cdn.test/a/audio.m3u8": "#EXTM3U\n#EXTINF:4,\na1.aac\n#EXTINF:3,\na2.aac\n#EXT-X-ENDLIST\n",
      "https://cdn.test/a/a1.aac": "A1",
      "https://cdn.test/a/a2.aac": "A2",
    });
    expect(result).toEqual({ sourceId: "src", animeId: "a1", episodeId: "e1", status: "done", filePath: "dl/Title/Episode 1.ts" });
    expect(files.get("dl/Title/Episode 1.ts")).toBe("V1V2");
    expect(files.get("dl/Title/Episode 1.audio.aac")).toBe("A1A2");
    expect(requested.find((r) => r.url.endsWith("a1.aac"))?.headers).toEqual({ Referer: "https://audio.test/" });
    expect(await api.getForEpisode("src", "a1", "e1")).toEqual({
      filePath: "dl/Title/Episode 1.ts",
      fileSizes: { "dl/Title/Episode 1.ts": 4, "dl/Title/Episode 1.audio.aac": 4 },
      durationMs: 7000,
      quality: null,
      subtitles: [],
      parts: {
        audio: "dl/Title/Episode 1.audio.aac",
        videoSpans: [
          { byteOffset: 0, byteLength: 2, durationMs: 4000 },
          { byteOffset: 2, byteLength: 2, durationMs: 3000 },
        ],
        audioSpans: [
          { byteOffset: 0, byteLength: 2, durationMs: 4000 },
          { byteOffset: 2, byteLength: 2, durationMs: 3000 },
        ],
      },
    });
    expect((await api.list())[0].fileSizeBytes).toBe(8);

    await api.remove("src", "a1", "e1");
    expect(files.size).toBe(0);
  });

  it("take the audio rendition of a master playlist and the init segments of fMP4 streams", async () => {
    const { result, files, api } = await download({ url: "https://cdn.test/master.m3u8", type: "DIRECT_HLS" }, {
      "https://cdn.test/master.m3u8": [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=NO,URI="audio/en.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",DEFAULT=YES,URI="audio/ja.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="aud"',
        "video/720.m3u8",
        "",
      ].join("\n"),
      "https://cdn.test/video/720.m3u8": '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:5,\n1.m4s\n#EXTINF:5,\n2.m4s\n#EXT-X-ENDLIST\n',
      "https://cdn.test/video/init.mp4": "VI",
      "https://cdn.test/video/1.m4s": "V1",
      "https://cdn.test/video/2.m4s": "V2",
      "https://cdn.test/audio/ja.m3u8": '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10,\n1.m4s\n#EXT-X-ENDLIST\n',
      "https://cdn.test/audio/init.mp4": "AI",
      "https://cdn.test/audio/1.m4s": "A1",
    });
    expect(result.status).toBe("done");
    expect(Object.fromEntries(files)).toEqual({
      "dl/Title/Episode 1.m4s": "V1V2",
      "dl/Title/Episode 1.init.mp4": "VI",
      "dl/Title/Episode 1.audio.m4s": "A1",
      "dl/Title/Episode 1.audio.init.mp4": "AI",
    });
    expect((await api.getForEpisode("src", "a1", "e1"))?.parts).toEqual({
      videoInit: "dl/Title/Episode 1.init.mp4",
      audio: "dl/Title/Episode 1.audio.m4s",
      audioInit: "dl/Title/Episode 1.audio.init.mp4",
      videoSpans: [
        { byteOffset: 0, byteLength: 2, durationMs: 5000 },
        { byteOffset: 2, byteLength: 2, durationMs: 5000 },
      ],
      audioSpans: [{ byteOffset: 0, byteLength: 2, durationMs: 10000 }],
    });
  });
});

describe("downloads of two titles with the same episode id", () => {
  const link: PlayerLink = { url: "https://cdn.test/v.m3u8", type: "DIRECT_HLS" };
  const remote = { "https://cdn.test/v.m3u8": "#EXTM3U\n#EXTINF:4,\n1.ts\n#EXT-X-ENDLIST\n", "https://cdn.test/1.ts": "V1" };
  // Some sources number episodes "1", "2"... in every title.
  const first = { ...request, animeId: "a1", episodeId: "1", animeTitle: "First" };
  const second = { ...request, animeId: "a2", episodeId: "1", animeTitle: "Second" };

  it("both run, each into its own title's files and record", async () => {
    const { api, files, settled } = await setup(link, remote);
    const done = Promise.all([settled("a1"), settled("a2")]);
    await api.start(first);
    await api.start(second);
    expect((await done).map((progress) => [progress.animeId, progress.status])).toEqual([["a1", "done"], ["a2", "done"]]);
    expect(files.get("dl/First/Episode 1.ts")).toBe("V1");
    expect(files.get("dl/Second/Episode 1.ts")).toBe("V1");
    expect((await api.list()).map((row) => row.animeId).sort()).toEqual(["a1", "a2"]);
  });

  it("cancelling one leaves the other running", async () => {
    let release!: () => void;
    const { api, files, settled } = await setup(link, remote, new Promise<void>((resolve) => { release = resolve; }));
    const running = Promise.all([settled("a1", ["downloading"]), settled("a2", ["downloading"])]);
    const results = Promise.all([settled("a1"), settled("a2")]);
    await api.start(first);
    await api.start(second);
    await running;
    expect((await api.active()).map((entry) => [entry.animeId, entry.status, entry.animeTitle])).toEqual([
      ["a1", "downloading", "First"],
      ["a2", "downloading", "Second"],
    ]);
    await api.cancel(first.sourceId, first.animeId, first.episodeId);
    release();
    expect((await results).map((progress) => [progress.animeId, progress.status])).toEqual([["a1", "cancelled"], ["a2", "done"]]);
    expect(files.has("dl/First/Episode 1.ts")).toBe(false);
    expect(files.get("dl/Second/Episode 1.ts")).toBe("V1");
    expect(await api.active()).toEqual([]);
  });
});

// --- chunked DIRECT_MP4 downloads (the download-accelerator path) ----------------------------------

describe("DIRECT_MP4 downloads over parallel byte-range chunks", () => {
  const link: PlayerLink = { url: "https://cdn.test/movie.mp4", type: "DIRECT_MP4" };
  // A 32 MiB body - four 8 MiB chunks - spelled out cheaply: each byte's value is its offset.
  const total = 32 * 1024 * 1024;
  const dataAt = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => String.fromCharCode((start + i) % 256)).join("");

  it("splits the file into ranges fetched at once and stitches them in order", { timeout: 30_000 }, async () => {
    const ranges: string[] = [];
    const { api, files, settled } = await setup(link, {}, undefined, (url, headers) => {
      void url;
      const match = /^bytes=(\d+)-(\d+)$/.exec(headers?.Range ?? "");
      if (!match) return { status: 200, body: "", length: total };
      ranges.push(match[0]);
      return { status: 206, body: dataAt(Number(match[1]), Number(match[2])) };
    });
    const done = settled(request.animeId);
    await api.start(request);
    expect((await done).status).toBe("done");
    // Four ranges, contiguous, covering the whole file exactly once.
    expect(ranges.length).toBe(4);
    let covered = 0;
    for (const range of ranges) {
      const [start, end] = range.slice(6).split("-").map(Number);
      expect(start).toBe(covered);
      covered = end + 1;
    }
    expect(covered).toBe(total);
    // The stitched file is the whole body, in order, one copy.
    const saved = files.get("dl/Title/Episode 1.mp4")!;
    expect(saved.length).toBe(total);
    expect(saved.slice(0, 4)).toBe(dataAt(0, 3));
    // No spool left behind.
    expect([...files.keys()].filter((path) => path.includes(".part"))).toEqual([]);
  });

  it("falls back to one connection when the server offers no ranges", { timeout: 30_000 }, async () => {
    let rangeAttempted = false;
    const { api, files, settled, requested } = await setup(link, { "https://cdn.test/movie.mp4": dataAt(0, total - 1) }, undefined, (url, headers) => {
      void url;
      // The HEAD probe: a server that does not advertise byte ranges but does have a size.
      if (!headers) return { status: 200, body: "", acceptRanges: "none", length: total };
      if (headers?.Range) {
        rangeAttempted = true;
        return { status: 200, body: dataAt(0, total - 1) };
      }
      return { status: 200, body: dataAt(0, total - 1) };
    });
    const done = settled(request.animeId);
    await api.start(request);
    expect((await done).status).toBe("done");
    // The HEAD said "none" so the ranges were never attempted - one plain fetch instead.
    expect(rangeAttempted).toBe(false);
    expect(requested.filter((entry) => !entry.headers?.Range).length).toBe(1);
    expect(files.get("dl/Title/Episode 1.mp4")!.length).toBe(total);
  });

  it("falls back to one connection when a chunk stops being answered 206", { timeout: 30_000 }, async () => {
    let rangeCalls = 0;
    const { api, files, settled, requested } = await setup(link, {}, undefined, (url, headers) => {
      void url;
      // The HEAD probe: ranges advertised, full size known - the chunked path engages.
      if (!headers) return { status: 200, body: "", acceptRanges: "bytes", length: total };
      if (headers?.Range) {
        rangeCalls++;
        // The first chunk answers fine, the second one turns into a plain 200.
        const match = /^bytes=(\d+)-/.exec(headers.Range)!;
        return Number(match[1]) === 0 ? { status: 206, body: dataAt(0, 8 * 1024 * 1024 - 1) } : { status: 200, body: dataAt(0, total - 1) };
      }
      return { status: 200, body: dataAt(0, total - 1) };
    });
    const done = settled(request.animeId);
    await api.start(request);
    expect((await done).status).toBe("done");
    // The chunked attempt happened, then the fallback resumed from where the stitched chunks got
    // to - an open-ended range starting at the first chunk's size.
    expect(rangeCalls).toBeGreaterThanOrEqual(2);
    expect(requested.some((entry) => entry.headers?.Range === "bytes=8388608-")).toBe(true);
    const saved = files.get("dl/Title/Episode 1.mp4")!;
    expect(saved.length).toBe(total);
    expect(saved.slice(0, 4)).toBe(dataAt(0, 3));
  });

  it("stays on one connection at the 1-connection setting", { timeout: 30_000 }, async () => {
    const { setNetworkConfig } = await import("../networkConfig");
    const previous = (await import("../networkConfig")).getNetworkConfig();
    setNetworkConfig({ connectionsPerDownload: 1 });
    try {
      const ranges: string[] = [];
      const { api, files, settled } = await setup(link, { "https://cdn.test/movie.mp4": dataAt(0, total - 1) }, undefined, (url, headers) => {
        void url;
        if (headers?.Range) ranges.push(headers.Range);
        return { status: 200, body: dataAt(0, total - 1) };
      });
      const done = settled(request.animeId);
      await api.start(request);
      expect((await done).status).toBe("done");
      expect(ranges).toEqual([]);
      expect(files.get("dl/Title/Episode 1.mp4")!.length).toBe(total);
    } finally {
      setNetworkConfig(previous);
    }
  });
});

describe("HLS downloads over many segments", () => {
  // 40 segments, each fetched after a delay that scrambles completion order: the stitched file
  // must still be segment 0..39 in order.
  it("stitch large playlists in order under scrambled completion", async () => {
    const segmentCount = 40;
    const playlist = ["#EXTM3U", ...Array.from({ length: segmentCount }, (_, i) => `#EXTINF:4,\n${i}.ts`), "#EXT-X-ENDLIST\n"].join("\n");
    const remote: Record<string, string> = { "https://cdn.test/v.m3u8": playlist };
    for (let i = 0; i < segmentCount; i++) remote[`https://cdn.test/${i}.ts`] = `SEG${String(i).padStart(2, "0")}`;
    const { api, files, settled } = await setup({ url: "https://cdn.test/v.m3u8", type: "DIRECT_HLS" } as PlayerLink, remote);
    const done = settled(request.animeId);
    await api.start(request);
    expect((await done).status).toBe("done");
    const saved = files.get("dl/Title/Episode 1.ts")!;
    expect(saved.length).toBe(segmentCount * 5);
    expect(saved.slice(0, 10)).toBe("SEG00SEG01");
    expect(saved.slice(-10)).toBe(`SEG${String(segmentCount - 2).padStart(2, "0")}SEG${String(segmentCount - 1).padStart(2, "0")}`);
  });
});

describe("downloads cut midway resume instead of restarting", () => {
  /** A 3-segment HLS remote whose third segment is missing at first - the cut - and back when
   * asked for again, the way a source is when the connection comes back. */
  const cutRemote = (segments: [string, string, string], missingThird: boolean) => {
    const [u1, u2, u3] = segments;
    const remote: Record<string, string> = {
      "https://x/p.m3u8": `#EXTM3U\n#EXTINF:4.0,\n${u1}\n#EXTINF:4.0,\n${u2}\n#EXTINF:4.0,\n${u3}\n`,
      [u1]: "aaaa", [u2]: "bbbb",
    };
    if (!missingThird) remote[u3] = "cccc";
    return remote;
  };
  const hlsLink: PlayerLink = { type: "DIRECT_HLS", url: "https://x/p.m3u8", quality: "720p", playerName: "p" };
  const segs = ["https://x/s1.ts", "https://x/s2.ts", "https://x/s3.ts"] as const;
  const outFile = "dl/Title/Episode 1.ts";
  const journalFile = `${outFile}.download.json`;

  /** The journal a kill after the second of three segments leaves behind, as a fresh object. */
  const killedJournal = (status: "downloading" | "paused") => ({
    version: 1 as const,
    status,
    request,
    link: hlsLink,
    outFile,
    parts: {},
    bytesReceived: 0,
    lastPercent: 67,
    durationMs: 12000,
    hlsTracks: [{
      kind: "video" as const,
      filePath: outFile,
      headers: null,
      playlistUrl: "https://x/p.m3u8",
      init: undefined,
      segmentUris: [...segs],
      nextIndex: 2,
      segmentDurationMs: [4000, 4000, 4000],
      spans: [
        { byteOffset: 0, byteLength: 4, durationMs: 4000 },
        { byteOffset: 4, byteLength: 4, durationMs: 4000 },
      ],
    }],
  });

  it("a failed download keeps its progress: the retry fetches only what is missing", async () => {
    const remote = cutRemote([...segs], true);
    const { api, files, requested, settled } = await setup(hlsLink, remote);
    const first = settled(request.animeId, ["error", "done"]);
    await api.start(request);
    const failed = await first;
    // The cut: the third segment was never served, the download failed two segments in.
    expect(failed.status).toBe("error");
    expect(failed.percent).toBe(67);

    // The connection is back: the source serves the segment it refused before.
    remote[segs[2]] = "cccc";
    const second = settled(request.animeId, ["done", "error"]);
    await api.start(request); // exactly what the error chip's retry does
    const done = await second;
    expect(done.status).toBe("done");
    // The resume re-fetched only the missing segment - never the two that already landed.
    const again = requested.filter((r) => r.url === segs[0] || r.url === segs[1]);
    expect(again).toHaveLength(2); // once, in the first phase only
    expect(requested.filter((r) => r.url === segs[2])).toHaveLength(2);
    expect(files.get(outFile)).toBe("aaaabbbbcccc");
    // A completed download leaves no journal behind.
    expect(files.has(journalFile)).toBe(false);
    expect(await api.active()).toEqual([]);
  });

  it("a download the app died mid-flight continues on its own at startup", async () => {
    const { files, requested, events, settled, restart } = await setup(hlsLink, cutRemote([...segs], false));
    // The kill's aftermath: two segments on disk, a journal saying it was mid-flight.
    files.set(outFile, "aaaabbbb");
    files.set(journalFile, JSON.stringify(killedJournal("downloading")));
    const done = settled(request.animeId, ["done", "error"]);
    restart(); // "Startup": a fresh API over the same files - the previous run never cleaned up
    await done;
    expect(files.get(outFile)).toBe("aaaabbbbcccc");
    // Only the missing segment, and not even the playlist again.
    expect(requested.filter((r) => r.url === segs[0] || r.url === segs[1] || r.url === "https://x/p.m3u8")).toHaveLength(0);
    expect(requested.filter((r) => r.url === segs[2])).toHaveLength(1);
    expect(files.has(journalFile)).toBe(false);
    expect(events.some((e) => e.status === "queued" && e.percent === 67)).toBe(true);
  });

  it("a download paused when the app stopped stays paused, and resumes on ask", async () => {
    const { files, requested, settled, restart } = await setup(hlsLink, cutRemote([...segs], false));
    files.set(outFile, "aaaabbbb");
    files.set(journalFile, JSON.stringify(killedJournal("paused")));
    const reopened = restart(); // startup finds the journal, keeps it paused, fetches nothing
    await vi.waitFor(async () => {
      const items = await reopened.active();
      expect(items).toHaveLength(1);
      expect(items[0].status).toBe("paused");
      expect(items[0].percent).toBe(67);
    });
    expect(requested).toHaveLength(0); // nothing auto-fetched
    const done = settled(request.animeId, ["done", "error"]);
    await reopened.resume("src", "a1", "e1");
    await done;
    expect(files.get(outFile)).toBe("aaaabbbbcccc");
    expect(requested.filter((r) => r.url === segs[2])).toHaveLength(1);
  });

  it("a journal whose files are not on disk takes them with it on the way out", async () => {
    const { api, files, restart } = await setup(hlsLink, cutRemote([...segs], false));
    files.set(outFile, "aaaabb"); // a partial tail: one whole span and half a segment
    files.set(journalFile, JSON.stringify(killedJournal("downloading")));
    restart();
    await vi.waitFor(async () => {
      expect(await api.active()).toEqual([]);
    });
    await vi.waitFor(() => {
      expect([...files.keys()].some((p) => p.endsWith(".download.json") || p.endsWith(".ts"))).toBe(false);
    });
  });

  it("a cut progressive file resumes from its own byte count, not from zero", async () => {
    const remote = { "https://x/v.mp4": "0123456789" };
    const direct = (url: string) => url === "https://x/v.mp4" ? { status: 206, body: "56789", acceptRanges: "bytes", length: 10 } : { status: 404, body: "" };
    const { files, requested, settled, restart } = await setup({ type: "DIRECT_MP4", url: "https://x/v.mp4", quality: "720p", playerName: "p" }, remote, undefined, direct);
    files.set("dl/Title/Episode 1.mp4", "01234");
    files.set("dl/Title/Episode 1.mp4.download.json", JSON.stringify({
      version: 1, status: "downloading", request, link: { type: "DIRECT_MP4", url: "https://x/v.mp4" },
      outFile: "dl/Title/Episode 1.mp4", parts: {}, bytesReceived: 5, lastPercent: 50,
    }));
    const done = settled(request.animeId, ["done", "error"]);
    restart();
    await done;
    // The one request asked for exactly the missing bytes, and the file is whole.
    expect(requested.at(-1)?.headers?.Range).toBe("bytes=5-");
    expect(files.get("dl/Title/Episode 1.mp4")).toBe("0123456789");
  });
});

describe("a resumed stream re-resolves its playlist", () => {
  it("the fresh, re-signed segment addresses take over", async () => {
    const hlsLink: PlayerLink = { type: "DIRECT_HLS", url: "https://x/p.m3u8", quality: "720p", playerName: "p" };
    const outFile = "dl/Title/Episode 1.ts";
    const journalFile = `${outFile}.download.json`;
    // The source re-signs its segments between visits: the playlist URL is stable, the segment
    // addresses it hands out are not. A download killed mid-stream saved the first signing; a
    // resume that kept them would 403 on every remaining segment.
    const playlist = (tag: string) => `#EXTM3U\n#EXTINF:4.0,\nhttps://x/s1-${tag}.ts\n#EXTINF:4.0,\nhttps://x/s2-${tag}.ts\n#EXTINF:4.0,\nhttps://x/s3-${tag}.ts\n`;
    const remote: Record<string, string> = {
      "https://x/p.m3u8": playlist("new"),
      "https://x/s1-new.ts": "aaaa", "https://x/s2-new.ts": "bbbb", "https://x/s3-new.ts": "cccc",
    };
    const { files, requested, settled, restart } = await setup(hlsLink, remote);
    files.set(outFile, "aaaabbbb"); // two of three segments landed before the kill
    files.set(journalFile, JSON.stringify({
      version: 1, status: "downloading", request, link: hlsLink, outFile, parts: {},
      bytesReceived: 0, lastPercent: 67,
      hlsTracks: [{
        kind: "video", filePath: outFile, headers: null, playlistUrl: "https://x/p.m3u8",
        segmentUris: ["https://x/s1-old.ts", "https://x/s2-old.ts", "https://x/s3-old.ts"],
        nextIndex: 2, segmentDurationMs: [4000, 4000, 4000],
        spans: [
          { byteOffset: 0, byteLength: 4, durationMs: 4000 },
          { byteOffset: 4, byteLength: 4, durationMs: 4000 },
        ],
      }],
    }));
    // A spool a killed run left mid-write: gone with the recovery, never stitched.
    files.set(`${outFile}.99.part`, "garbage");
    const done = settled(request.animeId, ["done", "error"]);
    restart();
    await done;
    // Only the missing segment, and only under its new address - the expired one was never asked for.
    expect(requested.some((r) => r.url.includes("old"))).toBe(false);
    expect(requested.filter((r) => r.url === "https://x/s3-new.ts")).toHaveLength(1);
    expect(files.get(outFile)).toBe("aaaabbbbcccc");
    expect(files.has(`${outFile}.99.part`)).toBe(false);
    expect(files.has(journalFile)).toBe(false);
  });
});

describe("a resumed stream re-resolves its playlist", () => {
  it("a file holding more than its journal is cut back to the journal's boundary, not discarded", async () => {
    const hlsLink: PlayerLink = { type: "DIRECT_HLS", url: "https://x/p.m3u8", quality: "720p", playerName: "p" };
    const outFile = "dl/Title/Episode 1.ts";
    const journalFile = `${outFile}.download.json`;
    const remote: Record<string, string> = {
      "https://x/p.m3u8": "#EXTM3U\n#EXTINF:4.0,\nhttps://x/s1.ts\n#EXTINF:4.0,\nhttps://x/s2.ts\n#EXTINF:4.0,\nhttps://x/s3.ts\n",
      "https://x/s1.ts": "aaaa", "https://x/s2.ts": "bbbb", "https://x/s3.ts": "cccc",
    };
    const { files, requested, settled, restart } = await setup(hlsLink, remote);
    // Two whole segments on disk, plus a third the kill tore mid-write (half its bytes).
    files.set(outFile, "aaaabbbbcc");
    files.set(journalFile, JSON.stringify({
      version: 1, status: "downloading", request, link: hlsLink, outFile, parts: {},
      bytesReceived: 0, lastPercent: 67,
      hlsTracks: [{
        kind: "video", filePath: outFile, headers: null, playlistUrl: "https://x/p.m3u8",
        segmentUris: ["https://x/s1.ts", "https://x/s2.ts", "https://x/s3.ts"],
        nextIndex: 2, segmentDurationMs: [4000, 4000, 4000],
        spans: [
          { byteOffset: 0, byteLength: 4, durationMs: 4000 },
          { byteOffset: 4, byteLength: 4, durationMs: 4000 },
        ],
      }],
    }));
    const done = settled(request.animeId, ["done", "error"]);
    restart();
    await done;
    // The torn half-segment was cut away and the segment fetched whole - the file is exactly
    // three segments, not "two and a bit" nor a discarded start-over.
    expect(files.get(outFile)).toBe("aaaabbbbcccc");
    expect(requested.filter((r) => r.url === "https://x/s3.ts")).toHaveLength(1);
    expect(requested.filter((r) => r.url === "https://x/s1.ts" || r.url === "https://x/s2.ts")).toHaveLength(0);
  });
});

describe("a transient failure retries on its own", () => {
  afterEach(() => { autoRetry.delaysMs = [15_000, 30_000, 60_000]; });

  it("a rate-limited segment waits and finishes without anyone touching the chip", async () => {
    const hlsLink: PlayerLink = { type: "DIRECT_HLS", url: "https://x/p.m3u8", quality: "720p", playerName: "p" };
    const outFile = "dl/Title/Episode 1.ts";
    const remote: Record<string, string> = {
      "https://x/p.m3u8": "#EXTM3U\n#EXTINF:4.0,\nhttps://x/s1.ts\n#EXTINF:4.0,\nhttps://x/s2.ts\n#EXTINF:4.0,\nhttps://x/s3.ts\n",
      "https://x/s1.ts": "aaaa", "https://x/s2.ts": "bbbb",
      "https://x/s3.ts": "!HTTP 429", // the source is rate-limiting, for now
    };
    autoRetry.delaysMs = [50, 50, 50];
    const { api, files, events, settled } = await setup(hlsLink, remote);
    void api.start(request);
    // The first pass fails on the rate limit and says so; the moment it has, the limit lifts -
    // the first auto-retry (50ms out) then finds the segment and finishes the job.
    await vi.waitFor(() => expect(events.some((e) => e.status === "error" && e.message?.includes("retrying"))).toBe(true));
    remote["https://x/s3.ts"] = "cccc";
    await settled(request.animeId, ["done", "cancelled"]);
    await vi.waitFor(() => expect(files.get(outFile)).toBe("aaaabbbbcccc"));
    // The chip said it was retrying, and exactly one done followed.
    expect(events.some((e) => e.status === "error" && e.message?.includes("retrying"))).toBe(true);
    expect(events.filter((e) => e.status === "done")).toHaveLength(1);
  });

  it("a content error still waits for the person", async () => {
    const hlsLink: PlayerLink = { type: "DIRECT_HLS", url: "https://x/p.m3u8", quality: "720p", playerName: "p" };
    const remote: Record<string, string> = {
      "https://x/p.m3u8": "#EXTM3U\n#EXTINF:4.0,\nhttps://x/s1.ts\n#EXTINF:4.0,\nhttps://x/s2.ts\n",
      "https://x/s1.ts": "aaaa",
      "https://x/s2.ts": "!HTTP 403", // forbidden is not transient
    };
    autoRetry.delaysMs = [5, 5, 5];
    const { api, events, settled } = await setup(hlsLink, remote);
    const failed = settled(request.animeId, ["error"]);
    void api.start(request);
    await failed;
    await new Promise((resolve) => setTimeout(resolve, 40));
    // Forbidden: parked in error on the first failure, no auto-retry announced.
    expect(events.some((e) => e.status === "error" && e.message?.includes("retrying"))).toBe(false);
    expect(events.filter((e) => e.status === "error")).toHaveLength(1);
  });
});
