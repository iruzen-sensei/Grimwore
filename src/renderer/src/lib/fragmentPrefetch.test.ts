// The parallel fragment prefetch's invariants, without a network: the window opens behind the
// playing segment (several connections at once), parked segments are served without a request, a
// seek flushes what was parked for the old position, a rendition switch flushes too, and the byte
// cap evicts oldest-first. The Base loader here stands in for the player's whole chain the way
// videoCache.test.ts's does: it counts every request that actually reaches "the network".
import { describe, expect, it } from "vitest";
import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext } from "hls.js";
import { createFragmentPrefetcher } from "./fragmentPrefetch";

const urls = ["https://cdn.test/v/1.ts", "https://cdn.test/v/2.ts", "https://cdn.test/v/3.ts", "https://cdn.test/v/4.ts", "https://cdn.test/v/5.ts"];
const altLevel = urls.map((_url, i) => `https://cdn.test/a/${i + 1}.ts`);
/** The playlist shape LEVEL_LOADED hands the player: fragments carrying their url. */
const frags = (list: string[]) => list.map((url) => ({ url }));

/** Stands in for the player's loader chain: every load() is a network request, answered in order. */
class FakeChain {
  static requests: string[] = [];
  static failures = new Set<string>();
  static bytes = new Map<string, number>();
  stats = { loaded: 0 };
  constructor(_config: HlsConfig) {}
  load(context: LoaderContext, _config: unknown, callbacks: LoaderCallbacks<LoaderContext>) {
    FakeChain.requests.push(context.url);
    if (FakeChain.failures.has(context.url)) {
      // A URL marked as failing fails once - the next request of it succeeds, so a test can
      // fail a prefetch without also failing the player's own later fetch of the segment.
      FakeChain.failures.delete(context.url);
      callbacks.onError({ code: 0, text: "failed" } as never, context, null as never, this.stats as never);
      return;
    }
    const size = FakeChain.bytes.get(context.url) ?? 3;
    callbacks.onSuccess({ url: context.url, data: new Uint8Array(size).buffer } as never, this.stats as never, context, null);
  }
  abort() {}
  destroy() {}
}

const segment = (url: string) => ({ url, type: "media-fragment", responseType: "arraybuffer" }) as LoaderContext;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The fake chain as the loader class the player's chain is: construction and load, nothing else. */
const asChain = (Fake: new (config: HlsConfig) => FakeChain) => Fake as unknown as new (config: HlsConfig) => Loader<LoaderContext>;

/** Loads `url` through the wrapped chain, resolving with the bytes hls.js would receive. */
function load(Loader: new (config: HlsConfig) => FakeChain, url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    new Loader({} as HlsConfig).load(segment(url), {}, {
      onSuccess: (response) => resolve((response.data as ArrayBuffer).byteLength),
      onError: () => reject(new Error("loader error")),
      onTimeout: () => reject(new Error("loader timeout")),
    });
  });
}

describe("fragmentPrefetch", () => {
  it("opens the window behind the playing segment: several requests at once, then cache hits", async () => {
    FakeChain.requests = [];
    const prefetcher = createFragmentPrefetcher({ ahead: 3 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));

    await load(Loader, urls[0]);
    await flush();
    // The playing segment plus its three successors all reached the network.
    expect(FakeChain.requests.slice(0, 4)).toEqual([urls[0], urls[1], urls[2], urls[3]]);

    // The successors are served from the window - no further requests for them.
    FakeChain.requests = [];
    await load(Loader, urls[1]);
    await load(Loader, urls[2]);
    await load(Loader, urls[3]);
    await flush();
    expect(FakeChain.requests).toEqual([urls[4]]);
    prefetcher.destroy();
  });

  it("serves a parked segment again after a re-request, without the network", async () => {
    FakeChain.requests = [];
    const prefetcher = createFragmentPrefetcher({ ahead: 1 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    await load(Loader, urls[0]);
    await flush();
    FakeChain.requests = [];
    await load(Loader, urls[0]); // a retry of the same segment
    expect(FakeChain.requests).toEqual([]);
    prefetcher.destroy();
  });

  it("flushes the window when a request is not the successor of the last (a seek)", async () => {
    FakeChain.requests = [];
    const prefetcher = createFragmentPrefetcher({ ahead: 2 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    await load(Loader, urls[0]);
    await flush();
    expect(FakeChain.requests).toContain(urls[1]);

    // Seek far ahead: the segments parked for the old position must not be served.
    await load(Loader, urls[4]);
    await flush();
    FakeChain.requests = [];
    await load(Loader, urls[0]); // back to the start - parked for position 4's window, not this
    // A fresh fetch (the window behind it reopening afterwards is exactly the point).
    expect(FakeChain.requests[0]).toBe(urls[0]);
    prefetcher.destroy();
  });

  it("flushes when a different level's playlist arrives (a rendition switch)", async () => {
    FakeChain.requests = [];
    const prefetcher = createFragmentPrefetcher({ ahead: 2 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    await load(Loader, urls[0]);
    await flush();

    prefetcher.setPlaylist(frags(altLevel)); // the same position, the other rendition
    await load(Loader, altLevel[1]);
    await flush();
    FakeChain.requests = [];
    await load(Loader, urls[1]); // the old rendition's parked copy was flushed with the switch
    expect(FakeChain.requests).toEqual([urls[1]]);
    prefetcher.destroy();
  });

  it("keeps the cache under its byte ceiling, evicting the oldest parked segment", async () => {
    FakeChain.requests = [];
    FakeChain.bytes = new Map([[urls[0], 3], [urls[1], 60], [urls[2], 60], [urls[3], 60], [urls[4], 60]]);
    const prefetcher = createFragmentPrefetcher({ ahead: 3, maxBytes: 120 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    await load(Loader, urls[0]);
    await flush();
    // 1.ts(3B) parks on its own fetch, then 2.ts/3.ts/4.ts (60B each) prefetch in: every
    // addition past 120B evicts the oldest parked - 1.ts first, then 2.ts.
    FakeChain.requests = [];
    await load(Loader, urls[1]);
    await load(Loader, urls[2]);
    await flush();
    // 1.ts was evicted, so a re-request of it must hit the network again.
    await load(Loader, urls[0]);
    expect(FakeChain.requests).toContain(urls[0]);
    FakeChain.bytes = new Map();
    prefetcher.destroy();
  });

  it("a prefetch that fails parks nothing and breaks nothing", async () => {
    FakeChain.requests = [];
    FakeChain.failures = new Set([urls[2]]);
    const prefetcher = createFragmentPrefetcher({ ahead: 2 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    await load(Loader, urls[0]);
    await flush();
    // 2.ts failed to prefetch; 3.ts is parked. hls.js asking for the failed one just fetches it.
    await expect(load(Loader, urls[1])).resolves.toBe(3);
    await expect(load(Loader, urls[2])).resolves.toBe(3);
    FakeChain.failures = new Set();
    prefetcher.destroy();
  });

  it("passes playlists, keys and byte-range fragments straight through, untouched", async () => {
    FakeChain.requests = [];
    const prefetcher = createFragmentPrefetcher({ ahead: 2 });
    prefetcher.setPlaylist(frags(urls));
    const Loader = prefetcher.wrap(asChain(FakeChain));
    const passthrough = (context: LoaderContext) => new Promise<void>((resolve, reject) => {
      new Loader({} as HlsConfig).load(context, {} as LoaderConfiguration, {
        onSuccess: () => resolve(),
        onError: () => reject(new Error("unexpected error")),
        onTimeout: () => reject(new Error("unexpected timeout")),
      });
    });
    await passthrough({ url: "https://cdn.test/v/list.m3u8", type: "playlist", responseType: "text" } as unknown as LoaderContext);
    await passthrough({ url: "https://cdn.test/v/key", type: "key", responseType: "arraybuffer" } as unknown as LoaderContext);
    await passthrough({ ...segment(urls[0]), rangeStart: 0, rangeEnd: 1023 });
    await flush();
    expect(FakeChain.requests).toEqual(["https://cdn.test/v/list.m3u8", "https://cdn.test/v/key", urls[0]]);
    prefetcher.destroy();
  });
});
