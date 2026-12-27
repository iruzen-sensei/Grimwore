import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { Bookmark, Check, Download, Home, LayoutGrid, Radio, Search, Settings, User } from "lucide-react";
import { History } from "lucide-react";

import { usePopoverTheme } from "@/lib/usePopoverTheme";
import { useUiStore } from "@/stores/uiStore";
import { useSpotlightStore } from "@/stores/spotlightStore";
import { useSourceUpdateCount } from "@/lib/sourceUpdates";
import { cn } from "@/lib/cn";
import { AvatarNavIcon } from "@/components/AvatarNavIcon";
import { clearSectionTitle, getSectionTitle, isRememberedTitlePath, type BrowseSection } from "@/lib/sectionTitleMemory";
import { ExpandButton } from "@/components/uibrik/ExpandButton";

// The desktop rail: icons only, always. Each entry is UIBrik's Expand Button - at rest a bare
// icon, on hover or keyboard focus the name eases out beside it (painting over the page content,
// the way a dock label does). The resizable full sidebar is gone by design: one rail width, one
// gesture, no mode to be stuck in. The phone has its own bottom bar and never sees this.
const RAIL_WIDTH = 68;
// The page backdrops that read --sidebar-width (the anime title page's poster wash) keep working:
// it is set to the rail's width, always.
const ICON_SIZE = 44;

const navigation = [
  // One home, one catalog, both kinds of content: manga has no entry of its own here - it is a
  // filter inside the catalog (and the home's continue-reading row carries in-progress manga).
  { to: "/", labelKey: "nav.home", icon: Home },
  { to: "/catalog", labelKey: "nav.catalog", icon: LayoutGrid },
  { to: "/search", labelKey: "nav.search", icon: Search },
  { to: "/library", labelKey: "library.title", icon: Bookmark },
  // History was reachable only from the home page's continue-watching action - which hides
  // itself entirely when nothing is in progress, leaving a page that exists nowhere visible
  // while holding both watch and reading history.
  { to: "/history", labelKey: "history.title", icon: History as typeof Bookmark },
  { to: "/downloads", labelKey: "downloads.title", icon: Download },
  { to: "/sources", labelKey: "nav.sources", icon: Radio },
] as const;

const bottomNavigation = [
  { to: "/settings", labelKey: "nav.settings", icon: Settings },
  { to: "/profile", labelKey: "nav.profile", icon: User },
] as const;

// Settings is where the hidden entries are brought back from, so it is never offered for hiding.
const ALWAYS_SHOWN = "/settings";

export function Sidebar() {
  const { t } = useTranslation();
  const sourceUpdateCount = useSourceUpdateCount();
  const hiddenNav = useUiStore((s) => s.hiddenNav);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  // Exposed as a CSS var so pages that paint a full-viewport-width fixed background of their own
  // (the anime detail page's blurred-poster backdrop) stop short of the rail's real width
  // instead of running full bleed underneath it.
  useEffect(() => {
    document.documentElement.style.setProperty("--sidebar-width", `${RAIL_WIDTH}px`);
  }, []);

  return (
    <aside
      className="relative z-20 flex shrink-0 flex-col overflow-visible border-r border-border bg-app-surface px-3 pb-5 pt-4"
      style={{ width: RAIL_WIDTH }}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <nav aria-label={t("nav.primary")} className="flex flex-col items-center gap-1">
        {navigation.filter((item) => !hiddenNav.includes(item.to)).map((item) => (
          <NavLink key={item.labelKey} to={item.to} label={t(item.labelKey)} icon={item.icon} badgeCount={item.to === "/sources" ? sourceUpdateCount : 0} />
        ))}
      </nav>
      <div className="mt-auto flex flex-col items-center gap-1 border-t border-border pt-3">
        {bottomNavigation.filter((item) => !hiddenNav.includes(item.to)).map((item) => (
          <NavLink key={item.to} to={item.to} label={t(item.labelKey)} icon={item.icon} />
        ))}
      </div>
      <AnimatePresence>{menu && <NavMenu at={menu} onClose={() => setMenu(null)} />}</AnimatePresence>
    </aside>
  );
}

function NavLink({
  to,
  label,
  icon: Icon,
  badgeCount = 0,
}: {
  to: "/" | "/catalog" | "/search" | "/library" | "/history" | "/downloads" | "/sources" | "/settings" | "/profile";
  label: string;
  icon: typeof Home;
  badgeCount?: number;
}) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).pathname });
  const section: BrowseSection | null = to === "/" ? "home" : to === "/catalog" ? "catalog" : null;
  const spotlightOpen = useSpotlightStore((s) => s.open);

  if (to === "/search") {
    // Quick search is a panel (Ctrl+K), not a page to move to - so it stays "on" rather than active.
    return (
      <ExpandButton
        icon={<Icon className="h-[17px] w-[17px]" strokeWidth={2} />}
        label={label}
        size={ICON_SIZE}
        radius={12}
        variant="ghost"
        aria-pressed={spotlightOpen}
        onClick={() => useSpotlightStore.getState().toggle()}
        className={cn(
          "backdrop-blur-md",
          spotlightOpen ? "bg-text/[.08] text-text" : "text-muted",
        )}
      />
    );
  }

  const isActive = pathname === to;
  return (
    <span data-browse-section={section ?? undefined} className="contents">
      <ExpandButton
        icon={
          <span className="relative">
            {isActive && <span className="absolute -left-3 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-accent" />}
            {to === "/profile" ? (
              <AvatarNavIcon active={isActive} className="h-[18px] w-[18px]" fallback={<Icon className="h-[17px] w-[17px]" strokeWidth={2} />} />
            ) : (
              <Icon className="h-[17px] w-[17px]" strokeWidth={2} />
            )}
            {badgeCount > 0 && <NavBadge count={badgeCount} />}
          </span>
        }
        label={label}
        size={ICON_SIZE}
        radius={12}
        variant="ghost"
        onClick={(event: React.MouseEvent) => {
          if (!section || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || pathname === to) {
            void navigate({ to });
            return;
          }
          // Clicking the section while already there, or while viewing its remembered title, returns
          // to the section itself. From any other page it opens that section's remembered title.
          const remembered = getSectionTitle(section);
          if (!remembered) {
            void navigate({ to });
            return;
          }
          if (isRememberedTitlePath(pathname, remembered)) {
            clearSectionTitle(section);
            void navigate({ to });
            return;
          }
          void navigate({ to: "/anime/$sourceId/$animeId", params: remembered });
        }}
        className={cn(
          "backdrop-blur-md",
          isActive ? "text-text" : "text-muted",
        )}
      />
    </span>
  );
}

/**
 * The count of installed sources with an update waiting, as a small red circle riding the corner
 * of the sidebar icon - the same shape and rule as the Android app's bottom-nav badge: a bare
 * number, or "9+" once double digits would no longer fit a circle this small.
 */
function NavBadge({ count }: { count: number }) {
  return (
    <span className="absolute -right-2.5 -top-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1 text-[11px] font-bold leading-none text-white">
      {count > 9 ? "9+" : count}
    </span>
  );
}

/** Right-click on the sidebar: every entry with a check, to show or hide it. */
function NavMenu({ at, onClose }: { at: { x: number; y: number }; onClose: () => void }) {
  const { t } = useTranslation();
  const popoverTheme = usePopoverTheme();
  const hiddenNav = useUiStore((s) => s.hiddenNav);
  const setNavHidden = useUiStore((s) => s.setNavHidden);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const items = [...navigation, ...bottomNavigation];
  // Kept inside the window: opened low on the screen it would otherwise hang off the bottom.
  const height = items.length * 36 + 44;
  const top = Math.min(at.y, window.innerHeight - height - 8);
  const left = Math.min(at.x, window.innerWidth - 232);

  return createPortal(
    <motion.div
      ref={root}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.12 }}
      style={{ ...popoverTheme, top, left, transformOrigin: "top left" }}
      className="fixed z-50 w-56 overflow-hidden rounded-xl border border-border bg-app-popover py-1 shadow-2xl"
    >
      <p className="px-3.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-muted">{t("nav.customize")}</p>
      {items.map((item) => {
        const shown = !hiddenNav.includes(item.to);
        const locked = item.to === ALWAYS_SHOWN;
        return (
          <button
            key={item.to}
            disabled={locked}
            onClick={() => setNavHidden(item.to, shown)}
            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-text transition-colors hover:bg-text/[.06] disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <item.icon className="h-4 w-4 text-muted" strokeWidth={2} />
            <span className="flex-1 truncate">{t(item.labelKey)}</span>
            {shown && <Check className="h-4 w-4 text-accent-text" strokeWidth={2.5} />}
          </button>
        );
      })}
    </motion.div>,
    document.body,
  );
}
