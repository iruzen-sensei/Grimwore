import { describe, expect, it, vi } from "vitest";
import { invokeProvider } from "./dispatch";

describe("invokeProvider getById", () => {
  it("passes the part on, so a script can answer with the title alone", () => {
    const getById = vi.fn((id: string, part?: string) => ({ id, part }));
    expect(invokeProvider({ getById }, "src", "getById", ["7", "core"])).toEqual({ id: "7", part: "core", sourceId: "src" });
    expect(getById).toHaveBeenCalledWith("7", "core");
  });

  it("asks for everything when no part is given - what an older host does", () => {
    const getById = vi.fn((id: string, part?: string) => ({ id, part }));
    expect(invokeProvider({ getById }, "src", "getById", ["7"])).toEqual({ id: "7", part: undefined, sourceId: "src" });
  });
});

describe("invokeProvider getTitleExtras", () => {
  it("returns what the script's getTitleExtras answers", () => {
    const getTitleExtras = vi.fn(() => ({ similarAnime: [{ id: "2", title: "Two" }] }));
    expect(invokeProvider({ getTitleExtras }, "src", "getTitleExtras", ["7"])).toEqual({ similarAnime: [{ id: "2", title: "Two" }] });
    expect(getTitleExtras).toHaveBeenCalledWith("7");
  });

  it("is null for a script without it - the host then has nothing to add", () => {
    expect(invokeProvider({}, "src", "getTitleExtras", ["7"])).toBeNull();
  });
});

describe("invokeProvider catalog methods", () => {
  it("search: the request crosses as a JSON string, results come back tagged", () => {
    const search = vi.fn((json: string) => {
      expect(json).toBe(JSON.stringify({ query: "night" }));
      return [{ id: "1" }, { id: "2" }];
    });
    const out = invokeProvider({ search }, "apkm:5", "search", [{ query: "night" }]);
    expect(out).toEqual([{ id: "1", sourceId: "apkm:5" }, { id: "2", sourceId: "apkm:5" }]);
  });

  it("latest: the limit crosses as the number it is, results tagged", () => {
    const latest = vi.fn((limit: number) => {
      expect(limit).toBe(6);
      return [{ id: "9" }];
    });
    expect(invokeProvider({ latest }, "src", "latest", [6])).toEqual([{ id: "9", sourceId: "src" }]);
  });

  it("getPlaybackGroups and getPlayerLinks pass their ids straight through", () => {
    const getPlaybackGroups = vi.fn(() => [{ id: "g", label: "Sub" }]);
    expect(invokeProvider({ getPlaybackGroups }, "src", "getPlaybackGroups", ["t1"])).toEqual([{ id: "g", label: "Sub" }]);
    expect(getPlaybackGroups).toHaveBeenCalledWith("t1");

    const getPlayerLinks = vi.fn(() => [{ kind: "DIRECT_MP4", url: "https://x/v.mp4" }]);
    expect(invokeProvider({ getPlayerLinks }, "src", "getPlayerLinks", ["t1", "g", "e1"])).toEqual([{ kind: "DIRECT_MP4", url: "https://x/v.mp4" }]);
    expect(getPlayerLinks).toHaveBeenCalledWith("t1", "g", "e1");
  });

  it("a null playback answer means no groups, not a crash", () => {
    const getPlaybackGroups = vi.fn(() => null as unknown as unknown[]);
    expect(invokeProvider({ getPlaybackGroups }, "src", "getPlaybackGroups", ["t1"])).toEqual([]);
  });
});

describe("invokeProvider manga methods", () => {
  it("getChapterList: present answers, absent sources answer empty (optional method)", () => {
    const getChapterList = vi.fn(() => [{ id: "c1", number: "1" }]);
    expect(invokeProvider({ getChapterList }, "src", "getChapterList", ["m1"])).toEqual([{ id: "c1", number: "1" }]);
    expect(invokeProvider({}, "src", "getChapterList", ["m1"])).toEqual([]);
  });

  it("getPageList: same convention - absent means no pages", () => {
    const getPageList = vi.fn(() => [{ index: 0, url: "https://p/1.jpg" }]);
    expect(invokeProvider({ getPageList }, "src", "getPageList", ["m1", "c1"])).toEqual([{ index: 0, url: "https://p/1.jpg" }]);
    expect(getPageList).toHaveBeenCalledWith("m1", "c1");
    expect(invokeProvider({}, "src", "getPageList", ["m1", "c1"])).toEqual([]);
  });
});

describe("invokeProvider settings and resolvers", () => {
  it("getSettings: absent answers an empty object the settings reader can walk", () => {
    const getSettings = vi.fn(() => [{ key: "lang", value: "en" }]);
    expect(invokeProvider({ getSettings }, "src", "getSettings", [])).toEqual([{ key: "lang", value: "en" }]);
    expect(invokeProvider({}, "src", "getSettings", [])).toEqual({});
  });

  it("resolve: the embed link crosses as a JSON string, candidates come back untagged", () => {
    const resolve = vi.fn((json: string) => {
      expect(JSON.parse(json).url).toBe("https://embed/x");
      return [{ kind: "DIRECT_HLS", url: "https://x/m.m3u8" }];
    });
    expect(invokeProvider({ resolve }, "src", "resolve", [JSON.stringify({ url: "https://embed/x" })])).toEqual([{ kind: "DIRECT_HLS", url: "https://x/m.m3u8" }]);
  });

  it("browserScript: a plain string in, a plain string out", () => {
    const browserScript = vi.fn(() => "window.fetch(...)");
    expect(invokeProvider({ browserScript }, "src", "browserScript", [JSON.stringify({ page: "x" })])).toBe("window.fetch(...)");
    expect(browserScript).toHaveBeenCalledWith(JSON.stringify({ page: "x" }));
  });
});

describe("invokeProvider account and social methods", () => {
  it("each method passes its argument as JSON and answers with the script's payload", () => {
    const answer = { ok: true };
    const provider = {
      login: vi.fn(() => answer),
      logout: vi.fn(() => null),
      listComments: vi.fn(() => [{ id: "c", text: "hi" }]),
      postComment: vi.fn(() => answer),
      reportPlayback: vi.fn(() => true),
      pingOnline: vi.fn(() => "pong"),
    };
    expect(invokeProvider(provider, "src", "login", [{ login: "a", password: "b" }])).toEqual(answer);
    expect(provider.login).toHaveBeenCalledWith(JSON.stringify({ login: "a", password: "b" }));
    expect(invokeProvider(provider, "src", "logout", [])).toBeNull();
    expect(provider.logout).toHaveBeenCalledWith(undefined);
    expect(invokeProvider(provider, "src", "listComments", [{ titleId: "1" }])).toEqual([{ id: "c", text: "hi" }]);
    expect(invokeProvider(provider, "src", "postComment", [{ text: "hi" }])).toEqual(answer);
    expect(invokeProvider(provider, "src", "reportPlayback", [{ videoId: "v", positionSeconds: 1 }])).toBe(true);
    expect(invokeProvider(provider, "src", "pingOnline", [])).toBe("pong");
  });

  it("a method the provider declares but does not implement fails loud, not silent", () => {
    expect(() => invokeProvider({}, "src", "login", [{ login: "a" }])).toThrow('declares login but does not implement it');
  });

  it("an unknown method is a compile-time exhaustive guard, not a silent undefined", () => {
    expect(() => invokeProvider({}, "src", "noSuchMethod" as never, [])).toThrow("Unknown extension method");
  });
});
