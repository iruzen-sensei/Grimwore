import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { hibiki } from "@/lib/hibiki";

/**
 * The phone layout: the Android build marks <html> with `mobile` before the first paint (see
 * vite.android.config.ts). Never true on desktop, however narrow the window - the desktop layout
 * stays exactly as it is.
 */
export const isMobile = document.documentElement.classList.contains("mobile");

/** Phone search remembers what it last searched, so opening it again (MobileSearchButton) shows it. */
export const mobileSearchMemory = { query: "" };
/** And which section it was opened from - a search started on a manga page searches manga
 *  sources, one started on an anime page the anime pick. Set at open time by the button; read
 *  by the search page. Starts as anime (the section the app opens onto). */
export const mobileSearchKindMemory: { kind: "anime" | "manga" } = { kind: "anime" };

// --- the system Back key ------------------------------------------------------------------------
// Whatever is on top answers first: an open sheet or menu registers a handler while it is open and
// closes itself; with none open, Back steps back through the app's history, and on the first screen
// it leaves to the launcher, as other apps do.

const backHandlers: Array<{ current: () => void }> = [];

/**
 * False inside a kept-alive page that is not the one on screen (__root keeps visited tabs mounted).
 * A sheet left open on such a page - a settings category, say - must not keep Back: it took the first
 * Back on whatever screen came next and closed itself out of sight, and the gesture looked swallowed.
 */
export const PageActiveContext = createContext(true);

/** While `active`, Back calls `onBack` instead of navigating - for sheets, menus and overlays. */
export function useBackHandler(active: boolean, onBack: () => void): void {
  const handler = useRef(onBack);
  handler.current = onBack;
  const pageActive = useContext(PageActiveContext);
  const on = active && pageActive;
  useEffect(() => {
    if (!on || !isMobile) return;
    const entry = { current: () => handler.current() };
    backHandlers.push(entry);
    return () => {
      const index = backHandlers.indexOf(entry);
      if (index >= 0) backHandlers.splice(index, 1);
    };
  }, [on]);
}

/**
 * Wires the Back key once, for the whole session. `goBack` steps the router's history; `goUp` is
 * for a screen with nothing behind it (opened from a link, or the app restored onto it) - it moves
 * to the screen above it and answers true, or answers false on the first screen, which leaves.
 */
export function installBackButton(goBack: () => void, goUp: () => boolean): () => void {
  const device = hibiki.device;
  if (!device) return () => {};
  return device.onBack(() => {
    const top = backHandlers[backHandlers.length - 1];
    if (top) {
      top.current();
      return;
    }
    // TanStack's history numbers its entries; 0 is where this session started.
    const index = (window.history.state as { __TSR_index?: number } | null)?.__TSR_index ?? 0;
    if (index > 0) goBack();
    else if (!goUp()) device.minimize();
  });
}

// --- page transitions ---------------------------------------------------------------------------
// Only the incoming page moves - the outgoing one is already gone (hidden or unmounted) by the
// time the route resolves. Switching tabs is a short fade in place; going to a title slides in
// from the right, coming back from the left. Nothing for the player: the screen turns on the way
// in and out, and a slide on top of that only reads as a stutter. Desktop plays the same pair:
// the hard cut between sidebar pages was the one place navigation still felt unpolished.
// Never from fully transparent: the WebView does not draw a layer at opacity 0, so the new page
// stayed blank for the whole animation and only popped in after it - a flash on every switch.

// Tabs, and the screens that are part of one (the library's views; settings and sources under the
// profile; the manga section's two screens): moving between them fades in place rather than sliding.
const TOP_LEVEL = new Set(["/", "/catalog", "/search", "/library", "/history", "/downloads", "/profile", "/settings", "/sources"]);
// The library's three views share one switch at their top: picking one only slides that switch's
// highlight (see LibrarySegments) - the page itself doesn't move.
const LIBRARY_VIEWS = new Set(["/library", "/history", "/downloads"]);

// Tab pages already shown once. A tab's first visit builds it from nothing - its first render, its
// data, its images - which on a phone outlasts the transition, so it played out unseen over a
// skeleton and the page popped in after. The first visit just shows the page; later visits fade.
const shownPages = new WeakSet<HTMLElement>();

function tabPageBox(pathname: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-page-scroll="${CSS.escape(pathname)}"]`);
}

function historyIndex(): number {
  return (window.history.state as { __TSR_index?: number } | null)?.__TSR_index ?? 0;
}

/** The x part of a computed `transform` ("matrix(...)" / "matrix3d(...)" / "none"), in px. */
function computedTranslateX(transform: string): number {
  if (transform === "none") return 0;
  const values = transform.slice(transform.indexOf("(") + 1, -1).split(",").map(Number);
  // matrix(a,b,c,d,tx,ty) has 6 entries; matrix3d(...) has 16, with tx at index 12.
  return values.length === 6 ? values[4] : values[12];
}

/** Animates the page box that `pathname` shows, each time it changes. */
export function usePageTransition(pathname: string): void {
  const previous = useRef<{ pathname: string; index: number } | null>(null);
  // The transition waiting for its first frame, so a newer navigation can call it off.
  const pending = useRef<(() => void) | null>(null);
  // The animation already under way, so a navigation that lands mid-flight can pick the page up
  // from where it actually is on screen instead of teleporting it back to the canned start frame.
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    pending.current?.();
    pending.current = null;
    const from = previous.current;
    const index = historyIndex();
    previous.current = { pathname, index };
    const tabBox = tabPageBox(pathname);
    if (tabBox) shownPages.add(tabBox);
    // Only the app's very first paint stays still. A tab's first VISIT of a session used to skip
    // the transition too (its data load outlasts the animation), which read as "there is no
    // transition" - most of what anyone clicks early in a session is a first visit, so nothing
    // ever seemed to move. The double-rAF below starts the animation off the page's first drawn
    // frame, which is the part that actually matters; a skeleton still painting under it is what
    // every major app animates over.
    if (!from || from.pathname === pathname) return;
    if (pathname.startsWith("/watch/") || from.pathname.startsWith("/watch/")) return;
    if (LIBRARY_VIEWS.has(pathname) && LIBRARY_VIEWS.has(from.pathname)) return;
    // Honored, but as no MOVEMENT rather than as no transitions (see the branch below).
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const box = tabBox ?? document.querySelector<HTMLElement>('[data-scroll-restoration-id="app-main"]');
    if (!box) return;

    const tabSwitch = TOP_LEVEL.has(pathname) && TOP_LEVEL.has(from.pathname);
    // A quick reversal catches the previous transition still under way. The computed style is
    // read before the cancel, while the running animation's effect still applies, so the new
    // transition starts from the page's live on-screen value - restarting it from the canned
    // edge frame is what a fast back-and-forth read as: the page jumping backwards mid-slide.
    const anim = running.current;
    let start: Keyframe;
    if (anim && anim.playState === "running") {
      const style = getComputedStyle(box);
      start = { opacity: Math.min(parseFloat(style.opacity), 1), transform: `translateX(${computedTranslateX(style.transform)}px)` };
      anim.cancel();
      running.current = null;
    } else if (reduced) {
      // Reduced motion means no MOVEMENT, not no transitions - skipping them entirely read as the
      // page hard-cutting. Under it every transition becomes this in-place fade, slides included.
      start = { opacity: 0.4 };
    } else if (tabSwitch) {
      // A fade-through, the Material pattern: the incoming page fades in rising slightly into
      // place. A tab is a place of its own - it does not arrive from the left or right - but a
      // plain 160ms 40%-opacity fade read as no transition at all, which is what the feedback
      // actually said.
      start = { opacity: 0, transform: "translateY(10px)" };
    } else {
      // A detail page arrives from the direction the navigation went: back moves it in from the
      // left, forward from the right.
      start = { opacity: 0.5, transform: `translateX(${index < from.index ? -32 : 32}px)` };
    }
    const options: KeyframeAnimationOptions =
      reduced ? { duration: 160, easing: "ease-out" } : { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };

    // A page shown for the first time can take longer to lay out and draw than the whole animation,
    // which then ran out before anything was on screen - no transition at all. So the page is first
    // drawn as the animation's first frame, and the animation starts once that frame is up.
    box.style.opacity = String(start.opacity);
    if (start.transform) box.style.transform = String(start.transform);
    const reset = () => {
      box.style.opacity = "";
      box.style.transform = "";
    };
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        pending.current = null;
        reset();
        running.current = box.animate([start, { opacity: 1, transform: "none" }], options);
      });
    });
    pending.current = () => {
      cancelAnimationFrame(frame);
      running.current?.cancel();
      running.current = null;
      reset();
    };
  }, [pathname]);
}
