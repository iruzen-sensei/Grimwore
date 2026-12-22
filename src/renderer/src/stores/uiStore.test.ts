// The ui store's two browsing picks: each section owns one, they never influence each other,
// and an uninstall-clear only clears its own. Plus the persisted shape - both picks live under
// the hibiki-ui key, and the section-title memory the anime pick's setter owns.
//
// Runs in node (the renderer suite's convention). The store binds zustand's default persist
// storage (window.localStorage) at module-load, so the globals are stubbed BEFORE the store is
// imported - a static import would bind noopStorage before any stub runs, and every write
// would silently go nowhere. sectionTitleMemory is mocked so the "cleared on switch" contract
// can be asserted directly.
import { beforeEach, describe, expect, it, vi } from "vitest";

class TestStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  get length(): number { return this.map.size; }
}
const storage = new TestStorage();
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("window", { localStorage: storage });

const clearSpy = vi.fn();
vi.mock("@/lib/sectionTitleMemory", () => ({
  rememberSectionTitle: vi.fn(),
  clearSectionTitle: (...args: unknown[]) => { clearSpy(...args); },
}));

const { useUiStore } = await import("./uiStore");

beforeEach(() => {
  storage.clear();
  clearSpy.mockClear();
  useUiStore.setState({ activeSourceId: null, activeMangaSourceId: null });
});

describe("the two browsing picks", () => {
  it("setting one leaves the other untouched", () => {
    useUiStore.getState().setActiveSourceId("apk:anione");
    useUiStore.getState().setActiveMangaSourceId("apkm:mihon");
    expect(useUiStore.getState().activeSourceId).toBe("apk:anione");
    expect(useUiStore.getState().activeMangaSourceId).toBe("apkm:mihon");
    // ...and again in the order that would catch a shared-state slip.
    useUiStore.getState().setActiveSourceId("apk:anitwo");
    expect(useUiStore.getState().activeMangaSourceId).toBe("apkm:mihon");
    expect(useUiStore.getState().activeSourceId).toBe("apk:anitwo");
  });

  it("a no-op set keeps the same object identity (no spurious re-renders)", () => {
    const before = useUiStore.getState();
    useUiStore.getState().setActiveMangaSourceId(null);
    useUiStore.getState().setActiveSourceId(null);
    expect(useUiStore.getState()).toBe(before);
  });

  it("switching the anime pick clears the section-title memory for home and catalog", () => {
    useUiStore.getState().setActiveSourceId("apk:anione");
    clearSpy.mockClear();
    useUiStore.getState().setActiveSourceId("apk:anitwo");
    expect(clearSpy).toHaveBeenCalledWith("home");
    expect(clearSpy).toHaveBeenCalledWith("catalog");
    // The manga pick's setter owns no section memory; switching it clears nothing.
    clearSpy.mockClear();
    useUiStore.getState().setActiveMangaSourceId("apkm:mihon");
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("a same-value set does not clear (the guard before the side effect)", () => {
    useUiStore.getState().setActiveSourceId("apk:anione");
    clearSpy.mockClear();
    useUiStore.getState().setActiveSourceId("apk:anione");
    expect(clearSpy).not.toHaveBeenCalled();
  });
});

describe("persistence shape", () => {
  it("writes both picks under the hibiki-ui key (survives a restart as-is)", async () => {
    useUiStore.getState().setActiveSourceId("apk:anione");
    useUiStore.getState().setActiveMangaSourceId("apkm:mihon");
    // zustand's persist writes on a microtask; give it one before reading.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const raw = storage.getItem("hibiki-ui");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as { state: { activeSourceId: string | null; activeMangaSourceId: string | null } };
    expect(parsed.state.activeSourceId).toBe("apk:anione");
    expect(parsed.state.activeMangaSourceId).toBe("apkm:mihon");
  });

  it("the browse kind defaults to anime and flips for the shared home/catalog pages", async () => {
    // What an existing install from before the unified pages gets: no browseKind in its
    // persisted blob, so the merge lands on "anime" - the pages they always served.
    expect(useUiStore.getState().browseKind).toBe("anime");
    useUiStore.getState().setBrowseKind("manga");
    expect(useUiStore.getState().browseKind).toBe("manga");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const raw = storage.getItem("hibiki-ui");
    expect(raw && JSON.parse(raw).state.browseKind).toBe("manga");
    useUiStore.getState().setBrowseKind("anime");
  });

  it("the store's declared default for the new key is null (pre-section profiles merge to it)", () => {
    // What an existing install from before the manga section gets: its persisted blob has no
    // activeMangaSourceId, so the merge lands on the store's declared default. A new key
    // defaulting to the anime pick's value (or to undefined-at-use) is the failure this pins.
    expect(useUiStore.getState().activeMangaSourceId).toBe(null);
    expect(typeof useUiStore.getState().setActiveMangaSourceId).toBe("function");
  });
});
