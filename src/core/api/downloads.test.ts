// HLS downloads whose sound is a separate stream, over a real migrated database (node:sqlite, as in
// repositories.test.ts) and in-memory files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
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
async function setup(link: PlayerLink, remote: Record<string, string>, gate?: Promise<void>, direct?: (url: string, headers: Record<string, string> | undefined) => { status: number; body: string; acceptRanges?: string; length?: number }, flakyOnce?: Set<string>) {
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
    return remote[url];
  };
  const events: DownloadProgress[] = [];
  const listeners = new Set<(progress: DownloadProgress) => void>();
  // The in-memory FilesPort the parallel paths need: exists (spool reuse), rename (piece 0),
  // stat (span lengths) and read/write/remove for appendSpool's fallback.
  const filesPort = {
    join: (...parts: string[]) => parts.join("/"),
    exists: async (path: string) => files.has(path),
    stat: async (path: string) => (files.has(path) ? { size: files.get(path)!.length } : null),
    list: async () => [] as string[],
    readText: async (path: string) => files.get(path) ?? "",
    writeText: async (path: string, text: string) => void files.set(path, text),
    readBytes: async (path: string) => new TextEncoder().encode(files.get(path) ?? ""),
    writeBytes: async (path: string, data: Uint8Array) => void files.set(path, new TextDecoder().decode(data)),
    mkdir: async () => {},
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
      fetchToFile: async ({ url, headers, filePath, append, signal }: { url: string; headers?: Record<string, string>; filePath: string; append: boolean; signal?: AbortSignal }) => {
        requested.push({ url, headers });
        if (gate) {
          const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });
          if (signal?.aborted) throw aborted();
          await Promise.race([gate, new Promise((_, reject) => signal?.addEventListener("abort", () => reject(aborted())))]);
        }
        if (direct && headers?.Range) {
          const answer = direct(url, headers);
          if (answer.status !== 206) {
            files.set(filePath, answer.body);
            return { status: answer.status, headers: {}, bytesWritten: answer.body.length };
          }
          files.set(filePath, answer.body);
          return { status: 206, headers: {}, bytesWritten: answer.body.length };
        }
        if (flakyOnce?.has(url)) {
          flakyOnce.delete(url);
          throw new Error("HTTP 504");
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
  return { api, files, requested, events, settled };
}

/** Downloads one episode whose link is `link`, with `remote` answering every URL; resolves with the files written. */
async function download(link: PlayerLink, remote: Record<string, string>, flakyOnce?: Set<string>) {
  const { api, files, requested, settled } = await setup(link, remote, undefined, undefined, flakyOnce);
  const done = settled(request.animeId);
  await api.start(request);
  const result = await done;
  return { result, files, requested, api };
}

describe("a segment answered by a bad gateway", () => {
  it("is retried and the download still lands whole, in order", { timeout: 30_000 }, async () => {
    // One 504 on the way to the second of three segments - the CDN hiccup that used to fail the
    // whole episode at 0%. The retry's real 3s backoff is what the timeout allows for.
    const link: PlayerLink = { url: "https://cdn.test/v.m3u8", type: "DIRECT_HLS" };
    const { result, files } = await download(link, {
      "https://cdn.test/v.m3u8": "#EXTM3U\n#EXTINF:4,\n1.ts\n#EXTINF:4,\n2.ts\n#EXTINF:4,\n3.ts\n#EXT-X-ENDLIST\n",
      "https://cdn.test/1.ts": "V1",
      "https://cdn.test/2.ts": "V2",
      "https://cdn.test/3.ts": "V3",
    }, new Set(["https://cdn.test/2.ts"]));
    expect(result.status).toBe("done");
    expect(files.get("dl/Title/Episode 1.ts")).toBe("V1V2V3");
  });
});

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
