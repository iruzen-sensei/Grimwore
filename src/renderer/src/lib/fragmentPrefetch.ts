// Parallel fragment prefetch: the download accelerator's technique (core/api/downloadParallel.ts)
// applied to streaming. hls.js fetches a stream's segments strictly one after the other - every
// segment pays a full request round-trip before its first byte moves, and none of that time
// overlaps. After a seek (or a stall, or a rendition switch) the buffer behind the playhead is
// empty and every next segment queues behind the previous one's round-trip: that queue is the
// "seeked forward and it just spins" a user sees.
//
// Same arithmetic as the downloader, same safety: while segment N is being fetched for playback,
// the next few (N+1..N+ahead) are fetched over connections of their own and parked in a small
// in-memory cache; when hls.js asks for them they are already whole. Each prefetch rides the very
// loader chain the player built (token rebasing, the disk cache, traffic counting, the stream
// proxy) - a fabricated context through a fresh instance of the same chain - so a prefetched
// segment is indistinguishable from one hls.js asked for itself.
//
// What keeps it safe: the cache is bounded in bytes (FIFO eviction), flushed the moment a request
// arrives that is not the successor of the last one served (a seek - everything parked was for a
// position that is no longer next) or when a different level's playlist is loaded (a rendition
// switch - the parked segments belong to the old rendition), and never serves anything but whole
// segments it fetched itself.
import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext, LoaderResponse, LoaderStats } from "hls.js";

type LoaderClass = new (config: HlsConfig) => Loader<LoaderContext>;
type LoaderInstance = Loader<LoaderContext> & {
  load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>): void;
  abort(): void;
  destroy(): void;
};

/** How many segments ahead of the playing one the prefetch keeps in flight. */
const DEFAULT_AHEAD = 3;
/** The prefetch cache's byte ceiling; the oldest parked segment drops once it is exceeded. */
const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;

/** The shape LEVEL_LOADED hands the player's fragments in (only the url is needed here). */
export interface PlaylistFragment {
  url: string;
}

export interface FragmentPrefetcher {
  /** The playlist of the level now playing; a different level's playlist flushes the cache. */
  setPlaylist(fragments: PlaylistFragment[]): void;
  /** The loader chain, wrapped so media segments are served from (and feed) the prefetch. */
  wrap(Base: LoaderClass): LoaderClass;
  /** Drops everything parked and stops the in-flight prefetches. */
  destroy(): void;
}

/** Stats shaped as a load that finished instantly - what a cache-served segment really was. */
function servedStats(bytes: number): LoaderStats {
  const now = performance.now();
  return {
    aborted: false,
    loaded: bytes,
    retry: 0,
    total: bytes,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: now, first: now, end: now },
    parsing: { start: now, end: now },
    buffering: { start: now, first: now, end: now },
  };
}

/** A fabricated media-segment context for a prefetch: exactly the fields the loader chain reads. */
function prefetchContext(url: string): LoaderContext {
  return { url, type: "media-fragment", responseType: "arraybuffer" } as LoaderContext;
}

export function createFragmentPrefetcher(options: { ahead?: number; maxBytes?: number } = {}): FragmentPrefetcher {
  const ahead = options.ahead ?? DEFAULT_AHEAD;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  /** url -> parked bytes, in arrival order (the eviction order). */
  const parked = new Map<string, ArrayBuffer>();
  let parkedBytes = 0;
  let playlist: PlaylistFragment[] | null = null;
  let playlistFirstUrl: string | null = null;
  let lastIndex: number | null = null;
  const inFlight: LoaderInstance[] = [];

  const drop = (url: string) => {
    const bytes = parked.get(url);
    if (bytes) {
      parked.delete(url);
      parkedBytes -= bytes.byteLength;
    }
  };

  const flush = () => {
    parked.clear();
    parkedBytes = 0;
  };

  const park = (url: string, bytes: ArrayBuffer) => {
    if (bytes.byteLength === 0) return;
    drop(url);
    parked.set(url, bytes);
    parkedBytes += bytes.byteLength;
    // FIFO: the oldest parked segment is the furthest behind the playhead.
    while (parkedBytes > maxBytes && parked.size > 1) {
      const oldest = parked.keys().next().value;
      if (oldest === undefined) break;
      drop(oldest);
    }
  };

  /** Kicks the prefetch window behind `index` in the current playlist, over the given chain. */
  const prefetchAfter = (index: number, Base: LoaderClass, hlsConfig: HlsConfig, loadConfig: LoaderConfiguration) => {
    if (!playlist) return;
    for (let offset = 1; offset <= ahead; offset++) {
      const fragment = playlist[index + offset];
      if (!fragment || parked.has(fragment.url)) continue;
      // A fresh instance of the very chain the player built - token rebasing, the disk cache,
      // traffic counting, the stream proxy - constructed with the same HlsConfig hls.js built
      // the wrapped loader with, so nothing in that chain sees a difference.
      const loader = new Base(hlsConfig) as LoaderInstance;
      inFlight.push(loader);
      loader.load(prefetchContext(fragment.url), loadConfig, {
        onSuccess: (response) => {
          const data = response.data;
          if (data instanceof ArrayBuffer) park(fragment.url, data);
        },
        onError: () => undefined,
        onTimeout: () => undefined,
      } as LoaderCallbacks<LoaderContext>);
    }
  };

  return {
    setPlaylist(fragments: PlaylistFragment[]) {
      // A different level's playlist (its first segment differs): the parked segments belong to
      // the rendition that just stopped playing - dead weight until the cap evicted them.
      const firstUrl = fragments[0]?.url ?? null;
      if (firstUrl !== playlistFirstUrl) flush();
      playlist = fragments;
      playlistFirstUrl = firstUrl;
    },

    wrap(Base: LoaderClass): LoaderClass {
      const PrefetchLoader = class PrefetchLoader extends (Base as new (config: HlsConfig) => LoaderInstance) {
        private readonly hlsConfig: HlsConfig;
        constructor(config: HlsConfig) {
          super(config);
          this.hlsConfig = config;
        }

        load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>): void {
          // Only whole media segments, only over the network; a byte-range fragment (a downloaded
          // episode's spans) never reaches this loader, and a playlist or key is hls.js's own to sequence.
          if (context.type !== "media-fragment" || !/^https?:/i.test(context.url) || context.rangeStart !== undefined || context.rangeEnd !== undefined) {
            super.load(context, config, callbacks);
            return;
          }
          const index = playlist ? playlist.findIndex((fragment) => fragment.url === context.url) : -1;
          // Neither the successor of the last request nor the request itself (a retry of the
          // same segment - a buffer append failure, say): a seek landed here, and everything
          // parked was for a position that is no longer next.
          if (lastIndex !== null && index !== -1 && index !== lastIndex + 1 && index !== lastIndex) flush();
          if (index !== -1) lastIndex = index;

          const hit = parked.get(context.url);
          if (hit) {
            drop(context.url);
            callbacks.onSuccess({ url: context.url, data: hit } as LoaderResponse, servedStats(hit.byteLength), context, null);
            if (index !== -1) prefetchAfter(index, Base, this.hlsConfig, config);
            return;
          }

          super.load(context, config, {
            ...callbacks,
            onSuccess: (response, stats, ctx, networkDetails) => {
              const data = response.data;
              // Park the fetched segment for a re-request (a retry after a buffer append failure,
              // say), and open the window behind it while the player buffers on.
              if (data instanceof ArrayBuffer) park(ctx.url, data);
              callbacks.onSuccess(response, stats, ctx, networkDetails);
              if (index !== -1) prefetchAfter(index, Base, this.hlsConfig, config);
            },
          });
        }
      };
      return PrefetchLoader as unknown as LoaderClass;
    },

    destroy() {
      for (const loader of inFlight.splice(0)) {
        try { loader.abort(); } catch { /* already gone */ }
        try { loader.destroy(); } catch { /* already gone */ }
      }
      flush();
      playlist = null;
      playlistFirstUrl = null;
      lastIndex = null;
    },
  };
}
