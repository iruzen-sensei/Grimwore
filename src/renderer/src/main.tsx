import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { RouterProvider, createHashHistory, createRouter } from "@tanstack/react-router";
import { TriangleAlert, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { routeTree } from "./routeTree.gen";
import "./lib/i18n";
import { startNetworkSync } from "./lib/networkSync";
import { startAiSync } from "./lib/aiSync";
import { startNewEpisodeChecks } from "./lib/newEpisodes";
import { startActiveDownloads } from "./stores/activeDownloadsStore";
// The two bundled families (OFL-licensed): Inter as SF Pro's stand-in body font, Nunito as SF
// Pro Rounded's stand-in display font. On Apple hardware the stacks in globals.css put the real
// SF Pro / SF Pro Rounded (ui-rounded) ahead of them, so the genuine fonts render there and
// these cover Android, Windows and Linux. Bundled rather than linked, so they work offline and
// under the CSP's default-src 'self'.
import "@fontsource-variable/inter";
import "@fontsource-variable/nunito";
import "./styles/globals.css";

const queryClient = new QueryClient({
  // refetchOnWindowFocus defaults to true in react-query - meant for a browser tab that's been
  // sitting stale while the user was elsewhere, but Electron's webContents can fire that same
  // focus event from far more mundane interactions than actually switching away and back (a
  // scroll, a click that briefly shifts focus between elements, ...). Every one of those was
  // silently refetching queries like recent-progress mid-interaction - components that derive
  // local state from query data (a scroll position, an in-flight index) don't expect their data
  // to be swapped out from under them like that, and it read as things randomly resetting for no
  // reason. Nothing here benefits from "revalidate on focus" the way a live web dashboard would.
  defaultOptions: { queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false } },
});

// Settings > Network to the host, and the traffic counter running from the first request.
startNetworkSync();
startAiSync();
startNewEpisodeChecks(queryClient);
// What is downloading right now, for the downloads indicator - from the first screen on.
startActiveDownloads();

// Middle-clicking any link (the hero's "Open" button, anime cards, ...) is Chromium's native
// "open in a new tab" gesture - main/index.ts forwards new-window requests to the real OS browser
// via shell.openExternal, so a stray middle-click (e.g. while starting a middle-click-drag
// autoscroll over the hero banner) launches an external browser on an internal app route instead
// of doing nothing. Suppress that default action app-wide; left-click navigation is unaffected.
window.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); }, { capture: true });

// Hash history, not the router's default browser (pushState) history - a packaged build loads the
// renderer via `mainWindow.loadFile(...)` (a real `file://` URL), not an http server like dev mode
// does, and pushState-based routes there resolve against that literal file path rather than a
// normal origin+pathname. Once onboarding completes and __root.tsx actually renders <Outlet/> for
// the first time, the router tries to match `location.pathname` - `/C:/.../dist/index.html` - against
// the route tree, matches nothing, and falls back to its default "Not Found" screen; every route
// after that first navigation staying broken the same way. Hash history keeps the whole route
// (`#/settings`, ...) after the `#`, which `file://` never touches, so it works identically in dev
// (over http) and in a packaged build (over file://) - there's no visible address bar in this app
// for the `#` to look out of place in anyway.
// Routes are code-split (see vite.config.ts's autoCodeSplitting), so the first click on an episode
// or a title pays for that chunk before anything can render. Preloading on intent - hovering the
// link - means the chunk is usually already in memory by the time the click lands, which is most of
// what makes a navigation feel instant rather than staged.
// The route lives in the page's address, so a page that loads again while the player is open -
// Android reloading a backgrounded WebView, a reload on the desktop - came back straight into the
// player, which then fetched links and started playing an episode nobody had just picked. Starting
// up, the player is never where the app opens: its title's page is, one tap away from the same
// episode.
const startupWatchRoute = window.location.hash.match(/^#\/watch\/([^/?#]+)\/([^/?#]+)\//);
if (startupWatchRoute) {
  window.history.replaceState(window.history.state, "", `#/anime/${startupWatchRoute[1]}/${startupWatchRoute[2]}`);
}

// Same for the reader: a deep link or a restored tab that would open straight into it lands on
// the manga's own page instead, one tap away from the same chapter.
const startupReadRoute = window.location.hash.match(/^#\/read\/([^/?#]+)\/([^/?#]+)\//);
if (startupReadRoute) {
  window.history.replaceState(window.history.state, "", `#/manga/${startupReadRoute[1]}/${startupReadRoute[2]}`);
}

// The router's built-in error screen is unstyled library chrome at unreadable sizes (a 9.6px
// "Show Error" button the geometry sweep caught in the wild); this is the app's own instead -
// same tokens as every other screen, the 44px touch floor, and a real retry.
function RouteErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  const { t } = useTranslation();
  const [details, setDetails] = React.useState(false);
  return (
    <div className="flex h-full items-center justify-center bg-bg p-6" role="alert">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-text/[.06]">
          <TriangleAlert className="h-6 w-6 text-muted" strokeWidth={1.75} />
        </div>
        <h1 className="text-xl font-bold text-text">{t("errors.title")}</h1>
        <p className="mt-3 text-sm leading-6 text-muted">{t("errors.hint")}</p>
        <div className="mt-6 flex items-center justify-center gap-3">
          <button type="button" onClick={() => reset()} className="flex min-h-11 items-center gap-2 rounded-2xl bg-accent px-5 text-sm font-semibold text-accent-fg active:opacity-90">
            <RotateCw className="h-4 w-4" strokeWidth={2.25} />
            {t("errors.retry")}
          </button>
          <a href="#/" className="flex min-h-11 items-center rounded-2xl bg-text/[.07] px-5 text-sm font-semibold text-text active:bg-text/[.12]">
            {t("errors.home")}
          </a>
        </div>
        <button type="button" onClick={() => setDetails((v) => !v)} className="mt-4 inline-flex min-h-11 items-center text-xs font-semibold text-muted active:text-text">
          {details ? t("errors.hideDetails") : t("errors.details")}
        </button>
        {details && <pre className="no-scrollbar mt-1 max-h-40 overflow-y-auto rounded-xl bg-text/[.05] p-3 text-left text-xs leading-relaxed text-muted select-text">{String(error)}</pre>}
      </div>
    </div>
  );
}

const router = createRouter({ routeTree, scrollRestoration: true, history: createHashHistory(), defaultPreload: "intent", defaultErrorComponent: RouteErrorComponent });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Every spring in the app ends within half a pixel by default and then snaps to its target, which is
          the shift text shows a moment after a panel has "fully" arrived. Running the springs down to a
          hundredth of a pixel makes that last snap invisible, everywhere at once. */}
      <MotionConfig transition={{ restDelta: 0.01, restSpeed: 0.05 }}>
        <RouterProvider router={router} />
      </MotionConfig>
    </QueryClientProvider>
  </React.StrictMode>,
);
