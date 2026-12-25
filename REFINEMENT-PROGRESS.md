# REFINEMENT-PROGRESS

The running file for the open-ended effort to refine, harden and de-track the whole app across
as many sessions as it takes. **Every session starts here**: read this file top to bottom, do the
next item, update the checklists and the session log, and commit the file with whatever shipped.

Rules for whoever picks this up (human or agent):
- Nothing is "done" until it is live-verified or covered by a test, and the gates pass (tsc,
  both suites, CI green on both workflows).
- Small, shippable steps. One PR-shaped commit per session at most, never a rewrite.
- Never break what works: the gates are non-negotiable, regressions roll back.
- The user's words for the goal: "more secure, bullet proof, loophole proof, and anonymous and
  not be trackable by anyone on the internet... all the sources we use shouldn't be able to track
  any of our data by any means."

---

## Session log
### 2026-12-25 (part 28) — the two live bugs fixed + UIBrik round 1 (00fa195)
- **Manga "no such column: complete"**: the migration journal's 0024 entry shipped with a
  hand-written timestamp older than 0023's, so both migrators silently skip it on updated
  installs. Idempotent PRAGMA-based heal now runs at every DB open on both platforms
  (core/db/heal.ts + tests pinning the bug itself).
- **Anime 403s**: challenged extension fetches now retry through the real hidden browser page
  (browserFetch) instead of replaying the clearance from Node's TLS, which Cloudflare rejects;
  challenge settle 4s -> 10s on both platforms; netFetch default UA aligned with the session's
  Chromium. Tests +3 in netFetch.test.ts.
- **UIBrik round 1**: all 7 components ported (components/uibrik/); wired: title save
  (BookmarkButton), sidebar icon rail (ExpandButton - resizable sidebar removed by design),
  episode/chapter download headers (DownloadButton, batch-driven), downloads/history/panel/XP
  deletes (InlineConfirm - the downloads confirm Modal is gone). Remaining wires: player Mute
  (scripts/uibrik-integrate-2.py), sources repository remove, sources-list Pagination, filter
  InterestPicker. Gates green, pushed 00fa195; CI watch + artifact delivery still owed.


### 2026-12-24 (part 18) — branding + the audit that starts this file (423372e → next)
- **Custom branding, from Settings > Appearance**: the app's own name (any text, ≤24 chars) and
  logo (any image from the gallery/file picker, downscaled to 256px and kept as a data URL that
  travels with settings) apply to the title bar's icon, the onboarding screen's icon + heading,
  and the window title. One Reset returns the built-ins. Honest limit, shown in the hint: the
  Android launcher's own icon and label come from the installed package - no running app may
  rewrite them; everything the app itself draws is covered.
- **The privacy audit** (below) - the table of what leaves the device and what it says about you.
- **First hardening, shipped**: platform http requests without their own User-Agent now send a
  common browser UA instead of undici's "node" (Stremio catalogs, AniSkip, and any source that
  forgot one); GitHub update checks stopped announcing "hibiki/<version>".
- Files: `stores/brandingStore.ts`, `components/BrandRow.tsx`, `platform/electron/http.ts`,
  `core/updates.ts`, settings/onboarding/titlebar/root patches.

### 2026-12-24 (part 19) — downloads that were cut midway resume; the metadata off-switch
- **The resume feature (the user's ask)**: an episode download cut by a failed request, a dropped
  connection or the app being killed now continues from where it stopped, never from zero.
  - A failed download keeps its entry and partial file: the error chip's retry (and re-asking for
    the same episode) resumes - only the missing segments/bytes are fetched.
  - Every download keeps an on-disk journal (`<file>.download.json`): link, resume point, span
    map. A journal that says "downloading" (the app died mid-flight) auto-queues at startup - that
    is the network-came-back case; "paused" ones wait for the user; a journal whose files don't
    back it up (partial trailing segment) is cleaned away with them.
  - Manga needed nothing: pages are individual files and a retried chapter already skips existing
    pages.
  - 5 new tests in core/api/downloads.test.ts (real sqlite, real core code): retry-after-error
    fetches only the missing segment; killed-mid-flight auto-resumes at startup; paused-stays-
    paused; unbacked-journal cleanup; MP4 resumes with `Range: bytes=N-` from its own byte count.
- **The optional-metadata off-switch** (privacy item #2): Settings > Network > "Only the sources'
  servers" stops AniSkip and Stremio catalog lookups entirely (core gates in skipTimes.ts /
  titleLogo.ts, NetworkConfig.disableThirdPartyMetadata, wired through networkSync). With it on,
  nothing but the source servers themselves is ever contacted.
- Live: app boots with the journal loader in the startup path (the one startup change). NOT yet
  live-verified end-to-end with a real source: the kill-mid-download / relaunch dance needs the
  JDK + gradle host build, which the recycled sandbox took with it - first item below.

### 2026-12-24 (part 20) — Android proxy; the resume feature hardened by a live pass
- **Android proxy support** (privacy item #1): one mutable shared state (ProxyConfig.java - the
  same accepted forms as desktop: http://, https://, socks5://, bare host:port) that every OkHttp
  stack reads per connection (Http.client for the app's own requests, NetworkHelper for the APK
  sources and images), plus the WebView's own loads through androidx.webkit ProxyController with
  127.0.0.1/localhost/::1 always bypassed (the app's own pages come from loopback). Applied live
  through hibiki.network.configure; the Settings row now shows on both platforms (Android-specific
  hint; DoH stays desktop-only). The desktop extension host was equally un-proxied - it takes the
  setting as --proxy now (HostProxy.kt), so source requests inside the host ride it too. A SOCKS
  setting is OkHttp-only (Chromium's per-app proxy is HTTP-only) - hints say so.
- **The resume feature, live-verified and hardened**: the live pass against a real source
  (AnimePahe via the rebuilt host) found three real conditions, all fixed:
  - the segment URLs a killed download saved are signed with an expiry - a resume now
    re-resolves its playlist and swaps in the fresh addresses (unit-tested: the expired ones are
    never requested);
  - the journal snapshot must be frozen at enqueue time and written atomically (temp + rename) -
    a live-object capture wrote journals describing states that never existed (more spans than
    nextIndex, bytes the file had not landed), which the loader then discarded;
  - a file whose tail runs past its journal (a kill between an append and its awaited
    checkpoint) is cut back to the boundary via the new files.truncate - at most one segment is
    re-fetched, not the download restarted. nextIndex is set inside the checkpointed step, so a
    resumed segment can never be appended twice.
  - Live results: SIGKILL at 9% auto-resumed on relaunch and continued; a rate-limited CDN
    (HTTP 429) failed the download and every retry resumed at segment 532 of 1778 - never from
    zero; a full download completed with 4 subtitle tracks and left no journal behind. Not yet
    live-seen in one continuous take: kill -> auto-resume -> 100% (the source rate-limited the
    sandbox first) - both halves are verified separately.
- Tests: 16 resume tests (main 508), host 98 (HostProxy parser 4), Android ProxyConfigTest via
  CI's testReleaseUnitTest, web 377. Next up: an auto-retry with backoff for rate-limited
  downloads (the 429 case is currently manual-retry), then browserFetchHost session UA.

### 2026-12-24 (part 21) — the brand row works like the profile picture; AI presets; auto-retry
- **Branding fixed** (the reported bug): the title bar and both onboarding screens read the
  branding store through `getState()` - a one-time snapshot - so a logo or name picked in
  Settings never reached them until something else re-rendered the bar. All subscribed now.
  The logo picker is the profile picture's flow: picked -> framed by hand in ImageCropper
  (drag/zoom/rotate, 256px WebP; a GIF passes through so its animation survives) -> stored.
  Live-verified in the running app: a typed name moves the window title as it is typed, and
  Save in the cropper lands the framed logo in the title bar instantly, no reload.
- **AI provider presets**: Settings > AI now offers Google Gemini (free-tier key from AI Studio;
  OpenAI-compatible endpoint generativelanguage.googleapis.com/v1beta/openai), Z.ai GLM
  (api.z.ai/api/paas/v4), and local Ollama - one tap fills endpoint and model, the key stays
  the person's own. No key ships inside the app: providers do not hand out keys an app could
  embed, and an embedded key is a leak by definition. The hint says where a free key comes from.
- **Downloads auto-retry** (the 429 case from part 20's live pass): a transient failure
  (HTTP 429/5xx, connection resets) retries on its own - three growing waits (15/30/60s), then
  the error chip is the truth. Progress past the failure point resets the count, a manual retry
  in the meantime wins the race, and content errors (403, broken playlists) still wait for the
  person. The waits are an exported mutable (`autoRetry`) so the tests run them at milliseconds;
  the harness got a "!HTTP 429" sentinel for per-request failures.
- Tests: downloads 18 (two new: the rate limit lifts and the download finishes on its own; a
  403 parks immediately), main 507, web 377. Live checks as above. Next up: browserFetchHost
  session UA, the IPC audit, the protocol handler re-read, the continuous kill->resume->100% take.

### 2026-12-25 (part 27) — your own wallpaper (with its own blur), and the seek bar as the real Jelly Slider

1. **Pre-baked launcher icons**: confirmed shipped in f60069b (Settings > Appearance > App icon,
   Android only: Logo / Framed / Glyph via activity-aliases).
2. **Background picture**: any image the user picks (Settings > Appearance > Background picture)
   becomes the app's background. lib/backgroundImage.ts downscales the pick to <=1920px JPEG
   (a data URL that survives restarts in the uiStore); __root.tsx paints it cover-fit as its own
   background-image, and the blur is a FIRST-CHILD overlay with backdrop-filter - it blurs only
   what is painted below it (the picture), never the pages. The blur slider is the Jelly Slider
   (0-40px, default 18), plus a readability scrim (dark in dark theme, milk in light). A picture
   also switches bg-theme-active (translucent chrome) like the gradients. Live-verified: pick ->
   blur(18px)+scrim layer, drag to 75% -> blur(30), remove -> clean.
3. **The video progress bar is the Jelly Slider component itself** (both desktop and mobile
   bars): JellySlider gained onDragStart/onDragEnd hooks, bufferedPercent + trackClassName +
   fillClassName pass-throughs, and its keyboard handler now stops propagation (a focused rail
   owns its arrows; the window shortcuts do not double-fire). The player's scrub logic became
   three callbacks (onScrubStart/Scrub/ScrubEnd) - the jump-back pill, live seek, hover all
   intact. Live-verified against a real MissAV stream: real-input drag seeks and fires the
   pill, arrows step exactly 1%, the goo bubble rises, aria-valuenow tracks. scripts/cdp-drag.mjs
   (new) drives trusted CDP mouse input - synthetic dispatchEvent dies at setPointerCapture.

 — the user's logo, liquid glass, why-manga-failed, and icon variants

1. **The logo the user sent** (upload/✧.jpg_9b877a11.png, 1024x1024) is now brand/icon.png and
   icon.ico: every Android layer (legacy, round, adaptive foreground, the splash dot) plus the
   Windows exe/installer. apply-brand derives the adaptive background from the image's own
   dominant tone (here #f8f8f8). scripts/make-brand-icon.py now writes the MONO variant to
   brand/icon-mono.png (not the main icon).
2. **Liquid glass** (github.com/HM-dev3/liquid-glass): its real technique is WebGL refraction
   over ITS OWN canvas scene - it cannot refract arbitrary DOM, so what an app can take is the
   study's own CSS mode (.lg-surface): frost + saturate + specular rim + hairline, PLUS the
   chromatic dispersion fringe faked as warm/cool inset rings. globals.css `.liquid-glass` /
   `.liquid-glass-strong` + components/GlassSurface.tsx. 13 surfaces swapped (player side
   sheet + jump-back pill, spotlight input + results, reader back button + no-next pill,
   sticky headers, profile corner buttons, history delete chip, card source badge, row page
   buttons, mobile search + downloads indicators). Live-verified via computed styles.
3. **"No manga source is fetching anything"**: NOT reproducible on current code - fresh
   install of AchyManga 1.6.2 (same version the user has), latest -> chapters -> pages all
   work; the reader opened chapter 4 with 5/5 pages rendered. The reader's loadFailed UI hid
   the actual error; it now shows the underlying message (host output, HTTP status, DNS).
   For the user: retry after updating to this build; if it still fails, the new message says
   why (likely region/antivirus/network on their machine).
4. **Android icon switching (the honest version)**: NO Android app can use an arbitrary image
   as its launcher icon at runtime (launchers read only compiled resources; the "icon changer"
   apps on the Play Store are launchers or pre-baked alias sets - Telegram's approach). What
   we shipped: three PRE-BUILT variants (logo = the user's picture, tile = it framed on a
   dark plate, mono = the glyph) switched in Settings > Appearance via three
   <activity-alias> entries + HibikiIconPlugin (DONT_KILL_APP). hibiki.appearance on Android
   only; the settings row hides on desktop. KNOWN TRADE-OFF: moving the LAUNCHER filter from
   MainActivity to aliases can drop the home-screen pin on some launchers after an UPDATE
   (the user re-pins once); switching variants does not kill the app.

 — Android icons, the jelly take, and the idle JVM

1. **Android icon/cover**: the APK still shipped the stock Android template icon (a green
   vector + webp layers). brand/icon.png (a generated Grimwore mark until the user drops
   their own 1024px PNG) now reaches EVERY layer: legacy ic_launcher + round (48dp densities),
   the adaptive foreground (108dp densities, edge-to-edge for the mask), the adaptive
   background (a color taken from the icon's own dominant tone, via @color), and the launch
   splash's animated dot (replaced by the icon on Android 12+'s 288dp canvas). The old .webp
   twins are deleted first - one resource per name or the build fails. brand/icon.ico (PIL,
   16-256px) does the same for the Windows exe/installer. apply-brand runs in both CIs; the
   default icons regenerate via scripts/make-brand-icon.py.
2. **Jelly Slider** (DesignBookmark's study, adapted): src/lib/jelly.ts (springs + keyboard
   math, 8 tests) + JellySlider/JellyThumb. Ten surfaces: the player's seek bar (visuals only -
   its scrub/jump-back/double-tap logic is untouched), volume, speed, the reader's page
   scrubber + brightness, search's rating + year sliders (commit-on-release via onActiveEnd),
   the dual year/episode range (jelly thumbs over the native dual inputs, kept for the
   nearest-thumb logic), the cropper zoom, and the settings rows. role=slider, arrows/Home/End,
   reduced motion collapses to critically damped. Live-verified: brightness drag 70->50 with the
   dim overlay following, page scrubber, player seek thumb + volume; the goo filter mounts once
   from __root.
3. **RAM round 2** (RAM-OPTIMIZATION-RESULTS.md): the JVM now stops after 15 idle minutes and
   respawns in 105ms - a manga user's idle returns to the 376MB floor. Guards: in-flight calls
   and live page windows count as activity (unit-tested). Packaged re-measured: no regression.
   GPU note: this sandbox's GPU began dying under video playback (CDP wedges); use
   --disable-gpu for live video checks, and restart Xvfb when it wedges.



1. **Branding "does nothing"** — the in-app name/logo DID work (verified live: title-bar logo,
   document.title/window title change the moment they are set), but it can only ever change what
   the app draws about itself. The OS-level identity (exe name, Start-menu entry, taskbar icon,
   Android launcher label) is build-time, which is what "the app still appears as hibiki" was
   about. NEW: `brand.json` at the repo root + `scripts/apply-brand.mjs` (run by both CI
   workflows) rewrites electron-builder's productName, the Android label, and a generated
   `src/shared/brand.ts` (BRAND_NAME) that main's window title and the renderer's fallbacks read.
   This repo's brand: "Grimwore". An icon is optional: put `brand/icon.ico` (+ `"icon"` in
   brand.json) for the Windows icon, `brand/icon.png` (+ `androidIcon`) for the APK launcher.
2. **Manga history** — the History page was anime-only. Now: a "Continue reading" section (per-
   manga rows from the same continueReading core the home row uses, resolved through the offline
   title cache), one-click removal (`hibiki.manga.removeMangaProgress` — clears the title's
   reading records, keeps downloaded chapters), and each card deep-links into the reader at the
   saved chapter. Plus: **History now has a sidebar entry** — on desktop it was reachable only
   through the home page's continue-watching action, which hides itself when nothing is in
   progress.
3. **Sources separated** — All/Anime/Manga segmented tabs filter all three sections (updates,
   installed, available); `kindBadgeOf` already existed for the badges.
4. **Reader enhanced** — double-page spread (paged mode; turns step 2, RTL rows reverse, resume
   snaps to the pair), brightness dimmer (25-100%, a black overlay), background color
   (black/gray/white). All persisted, i18n x3, 'd' flips double-page. Two live-caught bugs fixed:
   turnPage's closure missed doublePage/mode in its deps (toggles didn't apply until an unrelated
   re-render), and the exit cleanup snapshotted pages.length=0 from mount - every reader exit
   wrote pages=0 and marked the chapter read ("page 5 of 1" in history).
5. **The tests** — suites 514 + 377 green (a new apkSourcesPort fast-path test); the 200-page
   reader stress ran on the PACKAGED app: boot 372MB PSS, chapter open 434MB, full scroll 447MB,
   ~6 pages in memory whatever the chapter length, served through hibiki-download:// (the offline
   path). Queue indicator verified live: "Downloading 2 · 3 in queue" chip, clocks on queued
   rows, pause on running ones - with one fix: rows seeded from the one-shot active list on
   mount (pre-page-queue chapters never emitted an event this page heard).
6. **RAM 500+ → 200-300MB** — the honest numbers: the eager APK-host JVM with -Xmx768m measured
   552MB PSS at idle with NO manga source installed (the user's report, exactly). Fixes: the JVM
   heap is capped (-Xmx192m, SerialGC, metaspace/code-cache/stack caps -> 154MB serving a real
   source, install verified under the cap) and it never starts at all without an installed APK
   source (the port's list() answers from a directory read; warmUp is conditional). Packaged
   idle: 372MB (Chromium's floor for this app shape: main 179 + renderer 98 + gpu 42 + utility
   55). Reading a 200-page chapter: 447MB. A hard 200-300MB total is NOT reachable for an
   Electron app of this shape without removing features - the JVM waste (the actual 500+ report)
   is gone.

 — the user's three reports + the take that finally ran
- **Updates without consent (user report)**: the check hit akkirrai1337/hibiki at EVERY launch
  (shared RELEASES_URL), and with the auto-update toggle on it silently downloaded ~150MB and
  ran the installer - replacing this custom build with stock upstream. Fixed: the check is now
  opt-in ("Check for updates", default OFF, Settings > General, all three locales), and the
  silent auto-install path is DELETED - a download only ever starts from the Download button.
  Live-verified: no GitHub call at launch with defaults; the manual check still works.
- **Windows "laggy, doesn't open" (user report)**: main's startup path is local-only before the
  window shows (realpath'd extensions + handler registration), so the lag was the updater's
  launch-time download + the unsigned 158MB exe's AV scan, not the code. The updater cause is
  gone with the fix above; the AV-scan cost is inherent to unsigned builds (noted for the user).
- **Manga chapter queue indicator**: title-screen chip ("Downloading N / N in queue") fed by
  the one-shot active list + progress events, queued rows get the episode rows' clock, the
  sheet offers Cancel for queued/paused/running chapters (3 locales).
- **The continuous kill -> resume -> 100% take** - and the three bugs it caught, all fixed with
  regression tests: (1) a network-level abort mid-piece was reported as a PAUSE (runDownload
  reads AbortError as the user pausing), so the auto-retry never fired - foreign aborts are now
  re-labelled as network errors; (2) a piece the server stopped serving hung the whole run
  forever (no deadline) - pieces now carry a timeoutMs (segments 120s; chunks sized by their
  byte span), their half-written spool is removed on expiry; (3) THE big one: the parallel
  stitcher's cursor started at 0 while a resumed run's pieces start at nextIndex - a resumed
  parallel download NEVER STITCHED (bytes into spools, percent frozen, then misreported as a
  pause). Single-connection resumes had masked it all along. Plus: a double-start race (two
  start() calls before the async resolve creates the entry ran two concurrent downloads) now
  guarded by a claim set.
- Player bits live-verified (see robustness section): speed slider, quality cap, jump-back pill
  - with the desktop pill + {{time}} bugs found and fixed.
- Tests: main 513 + 3 JVM skips, web 377 (three new downloadParallel tests: foreign abort,
  piece deadline, resume cursor). BLOCKED today: manga-repo URLs 503 on raw.githubusercontent,
  so the manga/reader LIVE checks wait for a reachable manga source.

 — the security/privacy sweep: UA, IPC, protocols, sandbox
- **One stripped browser UA for every surface** (privacy item): derived at startup from
  Electron's own string with the `hibiki/x` and `Electron/x` tokens removed wherever they sit
  (they splice in BEFORE Safari's token), set on the default session before any window exists.
  All browser windows, the app's undici requests, and cleared requests now speak with the same
  string - keeping Cloudflare clearances valid and the app's own name out of every request.
  Auto-tracks Chromium across upgrades; updates.ts's one manual string aligned (Chrome/132).
  Live-verified end to end: no token in navigator.userAgent, then marketplace (25 extensions)
  -> source install (ani-liberty) -> real catalog data, all through the stripped UA.
- **IPC audit (all ~90 handlers)**: two fixes - window-open now only passes http/https to
  shell.openExternal, and extension ids are charset-guarded before they become file paths
  (install/installResolver/uninstall). The rest verified clean (see the security section).
- **Protocol handlers re-read**: realpath containment (downloads), charset+extension
  allowlist (profile), jailed-host proxy only (apk-image). No holes.
- **Extension sandbox verified**: vm context in a worker, bridge globals only; the honest
  vm-escape limit is documented in the security section above.
- Tests: main 507 + 6 skips (JVM ones run in CI), web 377. Live checks as above. Next up: the
  remaining live takes (kill->resume->100% continuous, part-17 player bits with a real stream,
  the 200-page reader stress test) and the manga chapter queue indicator.

---

## The privacy audit (2026-12-24, part 18)

What leaves the device, endpoint by endpoint. "Identifying" means it can single this user out.

| What | Endpoint(s) | Sends | Verdict |
|---|---|---|---|
| Telemetry/analytics | none - no SDK in deps, no beacon in code | — | **Nothing. Never added.** |
| Extension sources (catalog, search, players) | each source's own site | the request the source's own code makes; OkHttp UA of the extension; cookies scoped per source (host isolates jar per source id) | source sees your IP + what you browse on IT. No cross-source id. |
| Streams/video CDNs | the player link's host | the stream request + Referer the source's player needs | **The source sees your IP - unavoidable at the transport level; only the proxy (desktop) or a system VPN changes that.** |
| Title logos | Stremio/Kitsu + Cinemeta (public catalogs) | a plain GET by catalog id | no account, no id; since part 18 a browser UA |
| AniSkip skip times | api.aniskip.com | MAL id + episode number | no account, no id; browser UA since part 18 |
| Update check | GitHub releases API | a GET; browser UA since part 18 (was hibiki/version) | no id |
| Repositories | raw.githubusercontent.com | a GET per repo | no id |
| Cloudflare solving | the source's site, in a real window | the window's own UA + IP, earns the clearance cookie | tied to that source only |
| AniList/Shikimori sync | their APIs | only what the user signed in and enabled | opt-in, per account, obvious |
| Discord presence | Discord IPC (local) | only when enabled in Settings | local IPC, not a network call |
| DoH / proxy | Settings > Network | the chosen resolver / proxy | existing protections, on by choice |

**The honest truths to keep repeating to the user:**
1. A source you stream from necessarily sees your IP - that is how TCP works. Blending UAs and
   isolating cookies stops *cross-site profiling*, not the site you asked for data from. Full
   anonymity needs a proxy/VPN (desktop proxy exists; a system VPN covers both).
2. "The app itself" sends nothing: no telemetry, no ids, no beacons. The audit table is the proof.

### Privacy: done
- [x] No telemetry ever (verified: no analytics SDK in package.json, no beacon in code).
- [x] Cookies isolated per source in the APK host (jars keyed by source id - session 3.4 work).
- [x] Default UA on platform http = common browser (part 18) - no more "node" fingerprint.
- [x] Update check no longer names the app or version (part 18).
- [x] DNS-over-HTTPS (Settings > Network) - existed, verified present.
- [x] Desktop proxy (Settings > Network) - existed, verified present.
- [x] Data saver / poster sizes / logo skip on mobile - less traffic, harder to profile by volume.

### Privacy: next (pick in this order)
- [x] **Android proxy support** (part 20): live-applied to every OkHttp stack + the WebView
      (ProxyController, loopback bypassed); the host takes --proxy on desktop too; socks5 is
      OkHttp-only by platform (Chromium's per-app proxy is HTTP-only) - hints say so.
- [x] **Optional metadata off-switch** (part 19): Settings > Network > "Only the sources'
      servers" - AniSkip and Stremio lookups stop entirely; the defaults are unchanged.
- [x] UA freshness (part 22): the browser-side UA is now DERIVED at startup from Electron's own
      string (platform/electron/userAgent.ts) - it tracks the embedded Chromium across upgrades
      with nothing to bump. The one manual string left (updates.ts's GITHUB_USER_AGENT, Chrome/132)
      is on the standing checklist below.
- [x] browserFetchHost session UA (part 22): one stripped, app-token-free UA set on the default
      session before any window exists, so the challenge window, pooled fetch windows, resolvers,
      the app's own undici requests and every cleared request speak with the same string - which
      is exactly what keeps a cf_clearance usable. Live-verified: navigator.userAgent carries no
      hibiki/Electron token, and marketplace -> install -> catalog all work through it.
- [x] hls.js/dash.js Referer (part 22, code-verified): segment requests get exactly the source-
      registered playback headers, origin-scoped, with headers explicitly carried across CDN
      redirects (playerHeaders.ts); nothing beyond what the source needs is attached.

### Security: done
- [x] Extension APKs run in a jailed host process (apk-host), no main-process code.
- [x] Update downloads: trusted-host allowlist + file-name check + checksum (updates.ts).
- [x] contextIsolation, no nodeIntegration in the main window.

### Security: next
- [x] IPC audit (part 22, all ~90 handlers): two real holes found and fixed - the window-open
      handler passed ANY url scheme to shell.openExternal (now http/https only), and extension
      ids reached install/uninstall path joins unsanitized (a compromised renderer could write or
      delete outside the extensions dir; ids are now charset-guarded in runtime.install/
      installResolver/uninstall). Everything else verified clean: download/manga paths go through
      sanitizeFilename/safe(), the banner write is mime-allowlisted with a fixed name, thumbnails
      are DB-only, the release-open URL is prefix-checked, log paths are fixed.
      resolveFinalStreamUrl and the APK-image scheme remain renderer-reachable network fetches
      BY DESIGN (the renderer can already ask the source layer to fetch anything).
- [x] Protocol handlers re-read (part 22): hibiki-download:// resolves realpath and contains
      strictly inside the downloads dir (symlinks out resolve out -> 403); hibiki-profile:// is
      charset + extension allowlisted; hibiki-apk-image:// only ever proxies to the jailed APK
      host. No traversal or SSRF holes.
- [x] Extension .js payloads (part 22, verified): scripts run in a vm context inside a pooled
      worker thread with only bridge globals in scope (no require/process/Buffer). Honest limit,
      documented: a vm context with host-realm closures is not a hard wall - a deliberately
      malicious extension could escape to the worker's Node. The containment that matters is the
      worker thread (no main-process powers), the marketplace origin guard, and the trust model:
      extensions are code the user chose to install, the same as an APK source.

### Robustness/perf: done
- [x] Resumable episode downloads (part 19): errors keep their progress, retries resume, an
      on-disk journal survives kills and auto-resumes mid-flight ones at startup.
- [x] **One continuous kill -> auto-resume -> 100% live take** (part 23, DONE for real): "Fool
      Night" episode 2 killed at 55% mid-download, app relaunched, journal recovered it at
      exactly 55%, and it stitched through to "done in 78s, 647.1 MB" - file verified with
      ffprobe (1920x1080 h264+aac, full span map). The take caught THREE real bugs, all fixed
      and unit-tested (see part 23's entry below for what they were).

### Robustness/perf: next
- [ ] **Part-17 player bits - DONE live (part 23)**: speed slider + presets (1.5x slider, 0.5x
      preset, video.playbackRate follows), quality limit (dataSaver on + 480p caps capped a real
      stream at 480p, auto restored it to 1080p), jump-back pill (renders after a far scrub with
      the interpolated label; click handler code-verified - the 5s pill window made a scripted
      click-through flaky on this slow sandbox). Two real bugs found + fixed: the pill never
      rendered on the DESKTOP bar at all (mobile-only markup), and its {time} label never
      interpolated (single braces; i18n needs {{time}} - the mobile pill had shown the raw
      "{time}" since part 17).
- [ ] The reader stress-test (200-page chapter + offline) and the manga queue-indicator LIVE
      check: BLOCKED today - every manga APK repository (yuzono x2, keiyoushi) is 503ing this
      sandbox's IP on raw.githubusercontent (the anime repo recovered, the manga ones did not),
      and the APK host installs only over https. The queue-indicator code shipped typechecked
      with the suites green; the live checks need a reachable manga source.
- [x] **Auto-retry with backoff for rate-limited downloads** (part 21): 15/30/60s, three tries,
      then the error chip; progress past the failure resets the count; content errors never
      auto-retry. Unit-tested both ways.
- [ ] **One continuous kill -> auto-resume -> 100% live take** (both halves are separately
      verified; the source rate-limited the sandbox before they could be joined).
- [ ] Live-verify the part-17 player bits that were only compile-verified (speed slider,
      jump-back pill, quality limits) with a real stream.
- [ ] The reader: stress-test a 200-page chapter + the offline path after the 0024 migration.
- [ ] Chapter batch download UX: a queue indicator on the title screen (like episodes').

## Standing gates (every session)
tsc -b --noEmit; npm test (377); npm run test:main (501 + 3 JVM e2e skips on the sandbox -
CI runs them); CI green on android-apk + windows-installer; deliver the two builds to
/home/z/my-project/download/; AGENT-STATE.md gets its session note; this file gets updated.
