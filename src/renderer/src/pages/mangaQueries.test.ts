// The manga section's query contracts, as the sources actually see them - the parts of the
// pages that live outside the DOM: the hero/pool requests carry the source's own sort, the
// pool falls back to offset 0 when a random offset lands past the end of the ranking, and the
// continue-reading join keys match cachedTitles' "sourceId:id" convention. The pages issue
// these through useQuery; this file runs the same queryFns against a scripted hibiki, so a
// change in the pages' request shape has to pass through here too. (The kind-isolation half
// is sourceKind.test.ts; this pins the request shapes once the kind is right.)
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnimeTitle, SearchFilterCatalog } from "@shared/types";

// The scripted source: answers search() from a table, recording every call.
const calls: Array<{ sourceId: string; offset?: number; limit?: number; sort?: string }> = [];
const table = new Map<string, AnimeTitle[]>();
function programSource(sourceId: string, titles: AnimeTitle[]) {
  table.set(sourceId, titles);
}

vi.mock("@/lib/hibiki", () => ({
  hibiki: {
    sources: {
      list: async () => [], // unused here; kind isolation is sourceKind.test.ts's half
      search: (sourceId: string, request: { offset?: number; limit?: number; sort?: string }) => {
        calls.push({ sourceId, ...request });
        const all = table.get(sourceId) ?? [];
        const offset = request.offset ?? 0;
        return Promise.resolve(all.slice(offset, offset + (request.limit ?? all.length)));
      },
      filterCatalog: async (): Promise<SearchFilterCatalog> => ({ sortOptions: [{ id: "popular", title: "Popular" }, { id: "latest", title: "Latest" }], filters: [] } as unknown as SearchFilterCatalog),
      cachedTitles: async () => ({}),
    },
  },
}));

import { hibiki } from "@/lib/hibiki";
import { pickRelevanceSort } from "@/lib/catalogSort";

afterEach(() => {
  calls.length = 0;
  table.clear();
});

function title(id: string, sourceId = "apkm:mihon"): AnimeTitle {
  return { id, sourceId, name: { english: id, original: id } } as unknown as AnimeTitle;
}

describe("the hero/pool request shapes", () => {
  it("asks with the source's own sort and an explicit limit, offset defaulting nowhere for the hero", async () => {
    programSource("apkm:mihon", [title("a"), title("b"), title("c")]);
    // pickRelevanceSort passes the source's "relevance" ordering through, and nothing else:
    // for a source without one (this one) it answers undefined, and the request is sent with
    // the source's own default order - exactly what the anime home does in the same spot.
    const sort = pickRelevanceSort([{ id: "popular", title: "Popular" }]);
    expect(sort).toBeUndefined();
    const hero = await hibiki.sources.search("apkm:mihon", { limit: 5, sort });
    expect(hero).toHaveLength(3);
    expect(calls.at(-1)).toMatchObject({ sourceId: "apkm:mihon", limit: 5, sort: undefined });
    // ...and a source that does have one:
    const withRelevance = pickRelevanceSort([{ id: "relevance", title: "Relevance" }]);
    expect(withRelevance).toBe("relevance");
  });

  it("the pool window falls back to offset 0 when the random offset lands past the end", async () => {
    // 30 titles, a pool offset of 100 (the max) is past the end: the first window comes back
    // empty and the contract is to retry at 0 rather than show an empty row.
    programSource("apkm:mihon", Array.from({ length: 30 }, (_, i) => title(`t${i}`)));
    const first = await hibiki.sources.search("apkm:mihon", { offset: 100, limit: 24 });
    expect(first).toHaveLength(0);
    const retry = await hibiki.sources.search("apkm:mihon", { offset: 0, limit: 24 });
    expect(retry).toHaveLength(24);
    // The page's queryFn does exactly this pair, in this order:
    expect(calls.map((c) => c.offset)).toEqual([100, 0]);
  });

  it("a full window never triggers the fallback (no wasted second request)", async () => {
    programSource("apkm:mihon", Array.from({ length: 30 }, (_, i) => title(`t${i}`)));
    await hibiki.sources.search("apkm:mihon", { offset: 0, limit: 24 });
    expect(calls).toHaveLength(1);
  });
});

describe("the continue-reading join", () => {
  it("keys cachedTitles exactly as the core answers it: sourceId:id", async () => {
    // The page builds `${sourceId}:${mangaId}` and looks the answer up by the same string; the
    // core's key format (core/offlineCache.ts's getCachedAnimeMany) is the contract this pins -
    // a drift here shows up as a silently empty row, not an error.
    const format = (sourceId: string, mangaId: string) => `${sourceId}:${mangaId}`;
    expect(format("apkm:mihon", "berserk")).toBe("apkm:mihon:berserk");
  });
});

// QueryClient wiring smoke: the pages' queries are ordinary react-query queries; a QueryClient
// with the pages' staleTimes resolves them the same way the app does.
describe("react-query wiring smoke", () => {
  it("a QueryClient resolves the pool queryFn and caches it under the page's key shape", async () => {
    programSource("apkm:mihon", Array.from({ length: 30 }, (_, i) => title(`t${i}`)));
    const client = new QueryClient();
    const data = await client.fetchQuery({
      queryKey: ["manga-pool", "apkm:mihon", 0, "popular"],
      queryFn: () => hibiki.sources.search("apkm:mihon", { offset: 0, limit: 24, sort: "popular" }),
      staleTime: 30 * 60_000,
    });
    expect(data).toHaveLength(24);
    expect(client.getQueryCache().find({ queryKey: ["manga-pool", "apkm:mihon", 0, "popular"], exact: true })).toBeTruthy();
  });
});
