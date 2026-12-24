// The one browser User-Agent every surface of this app sends - desktop side.
//
// Why one UA: a Cloudflare clearance (the cf_clearance cookie) is bound to the User-Agent of
// the browser that earned it, so the challenge window, the pooled fetch windows, the resolver
// windows and the app's own requests must all speak with the same string or the clearance is
// worth nothing. And why a stripped one: Electron's own UA ends with the app's name and version
// ("... Chrome/134.0.0.0 Safari/537.36 hibiki/3.4.0 Electron/34.5.8") - a fingerprint no
// browser sends, announcing exactly which app is talking on every request the browser side
// makes. Removing the app tokens leaves the honest part: exactly the Chromium this build
// embeds, the same string on every window of the session.
//
// Derived at startup, never hardcoded: the Chromium version tracks whatever Electron this
// build ships on, with nothing to remember to bump (REFINEMENT-PROGRESS.md's privacy section).
import { app, session } from "electron";

let installed: string | null = null;

/** Electron's UA with the app's own tokens removed. Electron splices its tokens in *before*
 *  Safari's ("... hibiki/3.4.0 Chrome/132.0.6834.210 Electron/34.5.8 Safari/537.36"), so this
 *  drops any whitespace-separated token that is `Electron/<x>` or `<this app's name>/<x>`, wherever
 *  in the string it sits - a UA reordering them in an upgrade needs no edit here. */
function stripAppTokens(ua: string): string {
  const appName = app.getName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return ua
    .split(/\s+/)
    .filter((token) => !new RegExp(`^(Electron|${appName})/\\S+$`, "i").test(token))
    .join(" ");
}

/**
 * Sets the default session's User-Agent once, before any window opens on it. Called from the
 * app's bootstrap, right after Electron is ready and before the first BrowserWindow exists:
 * every window created afterwards inherits it (none of them passes a userAgent of its own),
 * and `webContents.getUserAgent()` - what the challenge flow hands to core as the clearance's
 * UA - answers it too.
 */
export function installBrowserUserAgent(): void {
  if (installed) return;
  const clean = stripAppTokens(session.defaultSession.getUserAgent());
  if (clean.length === 0 || clean === session.defaultSession.getUserAgent()) return;
  session.defaultSession.setUserAgent(clean);
  installed = clean;
}

/** The stripped UA the browser surfaces and cleared requests send. Null until
 *  installBrowserUserAgent has run (and forever on an Electron that already sends a clean UA) -
 *  callers keep their own plain-Chrome fallback string for that case. */
export function getBrowserUserAgent(): string | null {
  return installed;
}
