// fetchPiecesInParallel: the order, spool-reuse and failure invariants a parallel download
// rests on. The platform here is a tiny in-memory FilesPort; the pieces' fetches are delays that
// finish in a deliberately scrambled order, so a test that sees the right stitched result is
// proof the stitcher waited rather than assumed.
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { vi } from "vitest";
import { installPlatform } from "../platform";
import type { Platform } from "../../platform/types";
import { DEFAULT_NETWORK_CONFIG, setNetworkConfig } from "../networkConfig";
import { fetchPiecesInParallel, connectionLimit, appendSpool, retryTransient, type ParallelPiece } from "./downloadParallel";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

/** The in-memory file store: names to byte-lengths, plus what the target file holds. */
function memoryPlatform() {
  const files = new Map<string, Uint8Array>();
  const platform = {
    kind: "desktop",
    paths: { downloads: "/dl" },
    files: {
      join: (...parts: string[]) => parts.join("/"),
      exists: async (path: string) => files.has(path),
      stat: async (path: string) => (files.has(path) ? { size: files.get(path)!.length, mtimeMs: 0, isDirectory: false } : null),
      list: async (dir: string) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
      readBytes: async (path: string) => files.get(path) ?? new Uint8Array(),
      writeBytes: async (path: string, data: Uint8Array) => void files.set(path, data),
      writeText: async () => {},
      readText: async () => "",
      mkdir: async () => {},
      remove: async (path: string) => void files.delete(path),
      rename: async (from: string, to: string) => {
        files.set(to, files.get(from) ?? new Uint8Array());
        files.delete(from);
      },
    },
    http: { request: async () => ({ status: 200, url: "", headers: {}, body: "" }) },
    downloads: { fetchToFile: async () => ({ status: 200, headers: {}, bytesWritten: 0 }) },
    events: { emit: () => {} },
  } as unknown as Platform;
  installPlatform(platform);
  return { files, platform };
}

/** Pieces whose fetches resolve after the given delays, writing their index byte into a spool. */
function piecesOf(count: number, delaysMs: number[], store: Map<string, Uint8Array>): ParallelPiece[] {
  return Array.from({ length: count }, (_, i): ParallelPiece => ({
    index: i,
    path: `/dl/spool-${i}`,
    fetch: () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          store.set(`/dl/spool-${i}`, new Uint8Array([i]));
          resolve();
        }, delaysMs[i] ?? 0);
      }),
  }));
}

describe("fetchPiecesInParallel", () => {
  beforeEach(() => {
    setNetworkConfig({ ...DEFAULT_NETWORK_CONFIG, connectionsPerDownload: 4 });
  });
  afterEach(() => {
    setNetworkConfig(DEFAULT_NETWORK_CONFIG);
  });

  it("stitches in order whatever order the fetches complete in", async () => {
    const { files, platform } = memoryPlatform();
    // Piece 0 is the slowest, 1 and 2 finish first: any stitcher that didn't wait would show it.
    const pieces = piecesOf(4, [80, 1, 5, 20], files);
    const stitched: number[] = [];
    await fetchPiecesInParallel({
      pieces,
      appendPiece: async (piece) => {
        if (piece.index === 0) await platform.files.rename(piece.path, "/dl/target");
        else await appendSpool("/dl/target", piece.path);
        stitched.push(piece.index);
      },
    });
    expect(stitched).toEqual([0, 1, 2, 3]);
    // The target holds the pieces in order, and every spool is consumed.
    expect([...(await platform.files.readBytes("/dl/target"))]).toEqual([0, 1, 2, 3]);
    for (let i = 0; i < 4; i++) expect(await platform.files.exists(`/dl/spool-${i}`)).toBe(false);
  });

  it("fetches several pieces at once (more in flight than one)", async () => {
    const { files } = memoryPlatform();
    let inFlight = 0;
    let peak = 0;
    const pieces: ParallelPiece[] = Array.from({ length: 8 }, (_, i) => ({
      index: i,
      path: `/dl/spool-${i}`,
      fetch: () =>
        new Promise<void>((resolve) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          setTimeout(() => {
            files.set(`/dl/spool-${i}`, new Uint8Array([i]));
            inFlight--;
            resolve();
          }, 10);
        }),
    }));
    await fetchPiecesInParallel({ pieces, appendPiece: async () => {} });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(connectionLimit());
  });

  it("reuses a spool that already exists instead of fetching the piece again", async () => {
    const { files } = memoryPlatform();
    files.set("/dl/spool-1", new Uint8Array([1])); // a saved spool from an interrupted run
    let fetched = 0;
    const pieces: ParallelPiece[] = Array.from({ length: 3 }, (_, i) => ({
      index: i,
      path: `/dl/spool-${i}`,
      fetch: async () => {
        fetched++;
        files.set(`/dl/spool-${i}`, new Uint8Array([i]));
      },
    }));
    await fetchPiecesInParallel({ pieces, appendPiece: async () => {} });
    expect(fetched).toBe(2); // spool 1 was already there
  });

  it("rejects with the piece's error and does not stitch past it", async () => {
    const { files } = memoryPlatform();
    const pieces: ParallelPiece[] = Array.from({ length: 4 }, (_, i) => ({
      index: i,
      path: `/dl/spool-${i}`,
      fetch: async () => {
        if (i === 1) throw new Error("HTTP 500");
        files.set(`/dl/spool-${i}`, new Uint8Array([i]));
      },
    }));
    const stitched: number[] = [];
    await expect(
      fetchPiecesInParallel({ pieces, appendPiece: async (piece) => void stitched.push(piece.index) }),
    ).rejects.toThrow("HTTP 500");
    expect(stitched).toEqual([0]);
  });

  it("reports an abort (pause/cancel) as an AbortError, not a failure", async () => {
    memoryPlatform();
    const controller = new AbortController();
    const pieces: ParallelPiece[] = Array.from({ length: 4 }, (_, i) => ({
      index: i,
      path: `/dl/spool-${i}`,
      fetch: () =>
        new Promise<void>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        }),
    }));
    const promise = fetchPiecesInParallel({ pieces, appendPiece: async () => {}, signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await promise.then(
      () => expect.unreachable("should have rejected"),
      (error) => expect((error as Error).name).toBe("AbortError"),
    );
  });

  it("runs strictly one piece at a time at the 1-connection setting", async () => {
    setNetworkConfig({ connectionsPerDownload: 1 });
    const { files } = memoryPlatform();
    let inFlight = 0;
    let peak = 0;
    const pieces: ParallelPiece[] = Array.from({ length: 4 }, (_, i) => ({
      index: i,
      path: `/dl/spool-${i}`,
      fetch: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        files.set(`/dl/spool-${i}`, new Uint8Array([i]));
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
      },
    }));
    await fetchPiecesInParallel({ pieces, appendPiece: async () => {} });
    expect(peak).toBe(1);
  });
});

// retryTransient: the piece-level backoff. The fetch here counts its attempts and answers with
// whatever the test wants - the delays are shortened to milliseconds so the waits don't slow the
// suite down; what is under test is which answers get another try and which stand.
describe("retryTransient", () => {
  /** Answers once per attempt, in order; an "x" entry rejects with that message. */
  function attempts(answers: string[]): { run: () => Promise<string>; count: () => number } {
    let made = 0;
    return {
      count: () => made,
      run: () => {
        const answer = answers[Math.min(made, answers.length - 1)];
        made++;
        if (answer === "x") return Promise.reject(new Error("HTTP 504"));
        return Promise.resolve(answer);
      },
    };
  }

  it("retries a 504 and returns the next attempt's answer", async () => {
    const fetch = attempts(["x", "ok"]);
    await expect(retryTransient(fetch.run, { delays: [1, 1] })).resolves.toBe("ok");
    expect(fetch.count()).toBe(2);
  });

  it("retries a 429 as well, up to the two retries it has", async () => {
    // One initial attempt plus the two retries: the third try is the last one that can succeed.
    const flaky = { made: 0, run: () => (flaky.made++ < 2 ? Promise.reject(new Error("HTTP 429")) : Promise.resolve("third")) };
    await expect(retryTransient(flaky.run, { delays: [1, 1] })).resolves.toBe("third");
    expect(flaky.made).toBe(3);
  });

  it("stands by the error once the retries run out", async () => {
    const fetch = attempts(["x", "x", "x"]);
    await expect(retryTransient(fetch.run, { delays: [1, 1] })).rejects.toThrow("HTTP 504");
    expect(fetch.count()).toBe(3);
  });

  it("does not retry an answer that is not transient", async () => {
    const once = { made: 0, run: () => (once.made++ ? Promise.reject(new Error("unreachable")) : Promise.reject(new Error("HTTP 404"))) };
    await expect(retryTransient(once.run, { delays: [1, 1] })).rejects.toThrow("HTTP 404");
    expect(once.made).toBe(1);
  });

  it("does not retry when the download was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = attempts(["x", "ok"]);
    await expect(retryTransient(fetch.run, { signal: controller.signal, delays: [1, 1] })).rejects.toThrow("HTTP 504");
    expect(fetch.count()).toBe(1);
  });
});
