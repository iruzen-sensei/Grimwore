import { useEffect, useRef } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Bookmark, BookOpen, Home, LayoutGrid, Radio, User } from "lucide-react";
import { useSourceUpdateCount } from "@/lib/sourceUpdates";
import { cn } from "@/lib/cn";
import { AvatarNavIcon } from "@/components/AvatarNavIcon";
import { useUiStore } from "@/stores/uiStore";

// The phone's whole navigation: six places, each owning the screens reached from it. History and
// downloads live under the library, settings under the profile - the desktop sidebar's other
// entries, one level down. Sources are a tab of their own, one tap from anywhere: switching where the
// anime comes from used to be profile > settings > sources. Search is an icon on the screens that
// browse (MobileSearchButton) and belongs to no tab - the one it was opened from stays lit.
// The manga tab owns the section's screens outright: its home and catalog, and a manga title's
// page and reader (the /manga/... detail routes) - the tab stays lit under all four.
const tabs = [
  { to: "/", labelKey: "nav.home", icon: Home, owns: ["/"], kind: "anime" as const },
  { to: "/catalog", labelKey: "nav.catalog", icon: LayoutGrid, owns: ["/catalog"] },
  // The manga tab is a browse-mode switch, not its own screens anymore: it lands on the shared
  // home page with the manga body, and stays lit under a manga title's page and the reader.
  { to: "/", labelKey: "nav.manga", icon: BookOpen, owns: ["/manga/$sourceId/$mangaId", "/read/$sourceId/$mangaId/$chapterId"], kind: "manga" as const },
  { to: "/sources", labelKey: "nav.sources", icon: Radio, owns: ["/sources"] },
  { to: "/library", labelKey: "library.title", icon: Bookmark, owns: ["/library", "/history", "/downloads"] },
  { to: "/profile", labelKey: "nav.profile", icon: User, owns: ["/profile", "/settings"] },
] as const;

type TabPath = (typeof tabs)[number]["to"];

function tabFor(pathname: string): TabPath | null {
  // Exact entries first; then the param-route ones (a manga title's page, the reader), whose
  // literal "/manga/$sourceId/..." shape is matched as a prefix with the params filled in.
  const exact = tabs.find((tab) => (tab.owns as readonly string[]).includes(pathname));
  if (exact) return exact.to;
  const prefix = tabs.find((tab) => (tab.owns as readonly string[]).some((owned) => owned.includes("$") && pathname.startsWith(owned.slice(0, owned.indexOf("$")))));
  return prefix?.to ?? null;
}

/**
 * The page colour behind the status bar, so nothing scrolls visibly under the clock and icons. Solid
 * everywhere except the screens whose artwork is meant to run under the bar (the home hero, a title's
 * poster, the profile's banner): there it fades in over the first stretch of scrolling, as the
 * artwork leaves. Solid, it is the page's own colour, so a header continues under the bar unbroken.
 */
export function MobileStatusScrim() {
  const scrim = useRef<HTMLDivElement>(null);
  const pathname = useRouterState({ select: (s) => (s.resolvedLocation ?? s.location).pathname });
  const artwork = pathname === "/" || pathname === "/profile" || pathname.startsWith("/anime/");
  const artworkRef = useRef(artwork);
  artworkRef.current = artwork;
  const opacityFor = (scrollTop: number) => (artworkRef.current ? Math.min(1, scrollTop / 160) : 1);
  useEffect(() => {
    // scroll does not bubble, but capturing on the document sees every page's own scroll box.
    const onScroll = (event: Event) => {
      const target = event.target;
      // Only a page's own vertical scroll box - not a poster row scrolled sideways.
      if (!(target instanceof HTMLElement) || !scrim.current || !target.matches("[data-page-scroll], [data-scroll-restoration-id]")) return;
      scrim.current.style.opacity = String(opacityFor(target.scrollTop));
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the current screen through artworkRef
  }, []);
  // A page switch shows another scroll box, possibly scrolled elsewhere: start from its position.
  useEffect(() => {
    const box = document.querySelector<HTMLElement>(`[data-page-scroll="${pathname}"], [data-scroll-restoration-id="app-main"]`);
    if (scrim.current) scrim.current.style.opacity = String(opacityFor(box?.scrollTop ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opacityFor only reads refs
  }, [pathname]);
  return <div ref={scrim} aria-hidden className="mobile-status-scrim pointer-events-none fixed inset-x-0 top-0 z-30 h-[var(--safe-top)] bg-app-bg opacity-0" />;
}

/** Floating bar at the bottom of every screen except the player and a title page (it pins its watch button there). */
export function MobileTabBar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => (s.resolvedLocation ?? s.location).pathname });
  const sourceUpdateCount = useSourceUpdateCount();
  // A title page belongs to whichever tab it was opened from, so that tab stays lit under it.
  const lastTab = useRef<TabPath>("/");
  const owner = tabFor(pathname);
  if (owner) lastTab.current = owner;
  const active = owner ?? lastTab.current;
  // Two tabs share "/" (Home, Manga): each is lit only while its own kind is being browsed -
  // and a manga title's page or the reader is manga territory whichever kind the store says.
  const browseKind = useUiStore((s) => s.browseKind);
  const kindHere = pathname.startsWith("/manga/") || pathname.startsWith("/read/") ? "manga" : browseKind;

  return (
    <nav
      className="mobile-tabbar fixed inset-x-3 z-40 flex h-14 items-stretch rounded-[1.75rem] border border-border bg-app-popover shadow-[0_8px_28px_rgba(0,0,0,0.45)]"
      style={{ bottom: "calc(0.625rem + var(--safe-bottom))" }}
    >
      {tabs.map((tab) => {
        const isActive = tab.to === active && (!("kind" in tab && tab.kind) || tab.kind === kindHere);
        return (
          <button
            key={tab.labelKey}
            type="button"
            aria-current={isActive ? "page" : undefined}
            onClick={() => {
              if ("kind" in tab && tab.kind) {
                // A mode tab (Home, Manga): the kind flips before the navigation, so the shared
                // home page renders the right body even when already on it.
                useUiStore.getState().setBrowseKind(tab.kind);
              }
              if (pathname === tab.to) {
                // Already there: back to the top, the way a tab bar does it.
                document.querySelector<HTMLElement>(`[data-page-scroll="${tab.to}"]`)?.scrollTo({ top: 0, behavior: "smooth" });
                return;
              }
              void navigate({ to: tab.to });
            }}
            className={cn("flex flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium transition-colors", isActive ? "text-accent-text" : "text-muted active:text-text")}
          >
            <span className="relative">
              {tab.to === "/profile" ? (
                <AvatarNavIcon
                  active={isActive}
                  className="h-[21px] w-[21px]"
                  fallback={<tab.icon className="h-[21px] w-[21px]" strokeWidth={isActive ? 2.3 : 1.9} />}
                />
              ) : (
                <tab.icon className="h-[21px] w-[21px]" strokeWidth={isActive ? 2.3 : 1.9} />
              )}
              {tab.to === "/sources" && sourceUpdateCount > 0 && (
                <span className="absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white">{sourceUpdateCount > 9 ? "9+" : sourceUpdateCount}</span>
              )}
            </span>
            <span className="leading-none">{t(tab.labelKey)}</span>
          </button>
        );
      })}
    </nav>
  );
}
