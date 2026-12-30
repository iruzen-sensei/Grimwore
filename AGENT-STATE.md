# AGENT-STATE — the working memory of this fork

**Read this file FIRST, every session, before doing anything else.** The sandbox that works on
this repo gets recycled between sessions; its filesystem and any in-progress context are lost.
Everything that matters lives here and in CONTEXT.md, in git, on the `custom` branch of
`iruzen-sensei/Grimwore`. If you are an agent (or the author) starting fresh: this file is your
previous self. Update it at the end of every session that changes anything.

**2026-12-29: the working branch is now `foundation` (cut from `f14ddf0`), NOT `custom`.**
The user rejected every `custom` commit newer than `f14ddf0` — see the entry at the bottom
of this file before doing anything.

Companion files:
- `CONTEXT.md` — deep incident memory (the 1 GB+ offline playback bug, its four fixes, and the
  download-accelerator work). Read when touching playback, downloads, or the apk-host.
- `download/AGENT-STATE.md` in the workspace mirror — same content, delivered to the user.

## What this fork is

The user's customized build of **hibiki** (upstream: `https://github.com/akkirrai1337/hibiki`,
fetched as remote `upstream`, branch `main`). This fork lives at
`iruzen-sensei/Grimwore`, branch `custom` (default pushes go there), NOT a GitHub fork of
upstream — a standalone repo, so upstream cannot break it and nothing flows in automatically.

The user's wants, in their words: manga sources (yuzono repos, keiyoushi, "cursed"), fast
downloads on Windows and Android, offline playback of large files, and their customizations
preserved across any future upstream updates.

## Where things stand (update after every session)

| Date | Commit | What |
| --- | --- | --- |
| 2026-12-19/20 | `de9d249`..`d58a378` | Offline/large-file playback fixes (4 iterations, see CONTEXT.md); download accelerator (parallel piece fetching, `src/core/api/downloadParallel.ts`); Windows build pipeline; custom keystore signing |
| 2026-12-20 | `7c7b329` | Manga repos: Komikku index parsing, capability fix (`.animeextension.` = PLAYBACK else MANGA), preinstalled yuzono manga-repo + cursed-manga-repo; download speed readout (`speedBytesPerSecond`, `formatSpeed`) |
| 2026-12-20 | `05449d3` | keiyoushi fix: sibling index-spelling fallback (`rawIndexSiblings`), `.pb`→JSON mapping, spelling dedupe in `repositoryKey`, keiyoushi preinstalled (own seeding marker `apk-keiyoushi-repository-seeded`); AGENT-STATE.md created |
| 2026-12-21 | `f647cea` | "Sources fetch nothing" fix: keiyoushi extensions demand the default HTTP client carry no IgnoreGzip/Brotli interceptor - removed from both NetworkHelpers (Android + apk-host); okhttp-zstd added (their template's zstd DecompressionAlgorithm). JarFixer: 4 dex2jar/R8 families repaired (t1-t3 frames, <clinit> Object/Enum self-instantiation, coroutine-state allocation, inlined exception throws), CONVERTER_VERSION 3, COMPUTE_FRAMES with lenient common-superclass. Android verified end-to-end via live harness (`scripts/keiyoushi-test/drive.py`). Windows: one register-fusion case (z.o) remains - see Open items |
| 2026-12-21 | `f75265f` | FilesServer: Range cap scales with file size (size/40, clamped 3-16 MB) - far seeks into 1-2 GB downloads need ~4x fewer round trips; test updated |
| 2026-12-22 | `ffe9346`..`caea715` | Manga fetching fixed for real (dex ground truth vs baksmali, CONVERTER_VERSION 4; MangaDex 62 / MangaMillion 108 sources link, AchyManga live-verified); host READY before conversion (the Windows install timeout); one home/catalog for both kinds (`browseKind`); desktop range cap; tappable tags; deep audit committed (`docs/AUDIT-2026-12-22.md`); Apple-brief transition polish (interruptible page transitions, desktop gets them, press feedback, reduced-motion); visible build id (Settings → Data) + build-stamped installer names; host startup errors carry the host's output tail |
| 2026-12-24 | `f14ddf0` | The APK the user carries (sha256 `5af55ed1…`, byte-identical to this commit's CI artifact): reader follows phone rotation, visible manga downloads, player upgrades. **This is the last commit the user accepts** — everything on `custom` after it was rejected |
| 2026-12-29 | `foundation` | **The foundation decision** (see the bottom entry): `custom`'s 43 newer commits are rejected by the user; `foundation` = `f14ddf0` is the baseline all future work builds on |
| 2026-12-29 | `27710be`..`618f652` | Phase 2A opens (the design campaign): DESIGN.md captured from the code (impeccable scan mode + unslop tokens + the quality guide; binding), the geometry-sweep harness (workspace scripts, measures every element on every route at each width: escapes/overlaps/clipping/touch/tiny), and the first three verified fixes (below) |

Latest upstream at last check: `040b2bcf` (AniList imports). Not yet merged — nothing needs it.

## The layout that matters

- `src/core/marketplace.ts` — repository index parsing (Aniyomi array, Komikku object), URL
  candidate resolution (`repositoryIndexCandidates`, `rawIndexSiblings`), dedupe
  (`repositoryKey`). Tests: `src/core/api/marketplace.test.ts`.
- `src/core/api/repositories.ts` — the repository list + preinstall seeding (`seedOnce`, one
  marker per group; a later-arriving repo gets its own marker so existing installs receive it).
  Tests: `src/core/api/repositories.test.ts`.
- `src/core/api/downloads.ts` + `downloadParallel.ts` — the download engine (parallel pieces,
  resume, speed window `speedOf`).
- `android/app/src/main/java/app/hibiki/` — Android side; `apk/` holds the APK-source runtime
  (ApkMangaSourceAdapter = manga, ApkSourceRegistry routes `apk:`/`apkm:` ids).
- `apk-host/` — the desktop's Android-runtime host for APK sources (manga extensions work here
  too; supports Mihon manga API 1.6).
- `.github/workflows/android-apk.yml`, `windows-installer.yml` — CI; both must be green before
  delivering. Artifacts: `hibiki-apk`, `windows-installer`.

## Preinstalled repositories (the seed list)

hibiki-sources (`akkirrai1337/hibiki-sources`), yuzono anime-repo, yuzono manga-repo, yuzono
cursed-manga-repo, keiyoushi extensions. Each `seedOnce` marker: `default-repository-seeded`,
`apk-repository-seeded`, `apk-manga-repositories-seeded` (the yuzono manga pair, one shared
marker), `apk-keiyoushi-repository-seeded`. A user-removed repository stays removed: the marker
exists, so it never reseeds. To hand a NEW repository to existing installs later, give it a NEW
marker name (see keiyoushi's).

## Processes (do not re-derive; do not skip)

### Every session start
1. `cd /home/z/my-project/hibiki` (or re-clone from `https://github.com/iruzen-sensei/Grimwore.git`
   branch `custom` if the sandbox was recycled — token at `scripts/.gh-token`, use it as
   `https://iruzen-sensei:<token>@github.com/...`; never print it). The workspace mirror
   `app/hibiki` may or may not exist; the repo of record is GitHub.
2. Read this file and `CONTEXT.md`.
3. `npm install --no-audit --no-fund` (a fresh clone has no node_modules).
4. Check `git log --oneline -5` matches the table above; investigate any mismatch first.

### Before delivering anything
1. `npm run typecheck` — zero errors.
2. `npm run test:main` (core) and `npm test` (renderer) — all green. Current counts: 474 main
   (incl. skipped), 337 renderer. Counts grow with new tests; a drop means something broke.
3. Android: `cd android && JAVA_HOME=/tmp/jdk21 ./gradlew compileDebugJavaWithJavac -q --no-daemon`
   (JDK 21 from Adoptium if `/tmp/jdk21` is gone).
4. Commit to `custom`, push to origin. Watch BOTH workflows to green
   (`android-apk`, `windows-installer`) — poll the Actions API with the token.
5. Download both artifacts to `/home/z/my-project/download/`, update `APK-README.md` +
   `CONTEXT.md`, copy AGENT-STATE.md to `download/`, update the table above.

### Merging an upstream update (the "dev pushes an update" playbook)
1. `git fetch upstream main` — look at `git log custom..upstream/main --oneline`.
2. Merge in SMALL batches: `git merge upstream/main` is the last resort, not the first. Prefer
   cherry-picking the commits that touch what the user asked for, or `git diff` the specific
   files of interest and port changes by hand. Every conflict is a decision: keep ours unless
   the upstream change fixes a real bug or adds something the user wants.
3. The fork's crown jewels (never let upstream overwrite silently):
   - `src/core/marketplace.ts` Komikku parsing + `rawIndexSiblings` + capability derivation
   - `src/core/api/repositories.ts` preinstall seeding
   - `src/core/api/downloadParallel.ts` + the speed window in `downloads.ts`
   - The playback fixes in `android/.../LocalFiles.java`, `FilesServer`, `MainActivity`
     (see CONTEXT.md — 4 iterations of hard-won fixes)
   - The custom signing keystore + `scripts/android-apk.yml` signing steps
4. After ANY merge: full gates (typecheck, both suites, Android compile), then watch CI.
5. Update the table above with what came in and what was kept/ported.

### Golden rules
- The user's data (library, downloads, settings) survives APK-over-APK installs. Never ship
  anything that would require a clean install.
- The GitHub repo is the memory. If it isn't committed and pushed, it didn't happen.
- Verify claims against the real world (curl the repo URLs, read the real indexes) — the
  ecosystem's guides are frequently wrong (keiyoushi's own README hands out a URL that 404s).
- Deliverables go to `/home/z/my-project/download/` and must be linked to the user.
- Scripts the agent writes go under `/home/z/my-project/scripts/` (workspace) — the repo of
  record for app code is GitHub `custom`.

## Session 2026-12-21 (part 3): thorough audit + test pass (423fda8)

The requested deep test pass over the new features. Audit found 16 issues (3 critical), all
fixed: AI config lost on restart (now aiPrefsStore + aiSync, mirroring networkSync); one-way
source isolation (lib/sourceKind.ts pickSourceOfKind is now the one rule at every surface);
no manga source switcher (MangaSourcePicker + kind-aware sources page). Hardening: 30s
AbortSignal timeouts, friendly per-locale ai.* error mapping, tab-bar owns fixed with prefix
matching, manga genre chips/search buttons stay in-section, pool error states, auto-load
sentinel for the manga catalog.

New tests (26): sourceKind.test (isolation guarantee), uiStore.test (pick independence +
persistence), locales.test (3-locale key/placeholder parity - would have caught the earlier
broken-JSON session), ai.test +2 (timeout, armed signal), mangaQueries.test (request shapes,
offset-0 fallback, join-key format). Gates: tsc -b, 357+485, Android green.

Lesson recorded: renderer tests run in node without jsdom - zustand persist tests must stub
localStorage/window BEFORE importing the store (dynamic import), or the persist binds
noopStorage and writes go nowhere.

## Session 2026-12-21 (part 4): Windows install-over-locked-file (74e5e58)

User report: every extension install/update failed with "Tried to overwrite the destination,
but failed to delete it" (exts\\*.ext), anime sources stopped installing, and the app looked
stuck in "manga mode". Investigated with fd-counting tests against the real MissAV + AchyManga
APKs: the host leaks nothing (ApkFile use{}-closed, ApkVerifier closes) - the lock is external
(antivirus on the freshly written file, or a second app instance), and the old code had ZERO
retries and JVM-internal wording.

Fix: ExtensionStore.replaceFile/deleteFile - 6 attempts, growing backoff (~3s), GC nudges,
and a plain-words error naming the usual suspects; uninstall no longer fails silently. Proven
by ReplaceRetryTest: a lock released mid-window lets the install through.

Found along the way (because the host suite was finally RUN - no workflow ever had): the
JarFixer invented-type detection searched the REMAPPED output for pre-rename names (never
matches) - the rename repair never fired; detection now reads the raw class (token-exact,
super/interfaces/descriptors/instructions).

CI: release.yml + windows-installer.yml now run host :test (not just bundle) with real fixture
APKs (fetch with retry + ZIP-magic validation; $PWD-relative paths - bash /tmp vs JVM /tmp on
Windows differ). Host tests: 92/92. JS: 361 + 488. UI: colored Anime/Manga word badges on
every sources card (en/ru/uk) - "no way out of manga mode" was mostly nobody seeing which
cards belong to which section. MissAV's dex still trips a JVM-verify corner on the Windows
runner (Bad type on operand stack, z.o @188 m1 vs ArrayList) - open item below.

## Session 2026-12-21 (part 5): RAM optimization per the user's guide (abcf9e0)

Followed upload/ram-optimization-guide.md rules: measure first, one change at a time,
before/after per change, skip list. Harness: scripts/ram-optimization/ (seed_chapter.py
seeds a real 50-page 1600x2400 downloaded chapter + minimal JS source; run_session.cjs
drives the packaged app under Xvfb via CDP and snapshots per-process PSS; RESULTS.md has
the numbers). Key gotchas for future sessions: unpackaged prod main needs resources/
migrations -> build with `npx electron-builder --dir --linux`; userData is .config/
hibiki-desktop only when packaged; better-sqlite3 needs @electron/rebuild for the local
electron; `npm run android:build` (cap sync) before android gradle; never `git add -A`
without checking for Electron `core` crash dumps (~1 GB, GitHub rejects at 100 MB - now
gitignored).

MEASUREMENT FIRST found a real bug: CSP img-src was missing hibiki-download: - every <img>
of a downloaded manga chapter was silently blocked (media-src/connect-src had it, fetch()
worked, so nothing looked wrong; webtoon showed collapsed 24px rows). Fixed + cspSchemes.test
(afa5a09).

TRUE BASELINE (CSP fixed): boot 381, chapter-open 959 MB (renderer 666: ALL 50 pages decoded
at once), scrolled 414. The "800+ MB" report is this scenario.

FIX (abcf9e0): webtoon pages load in a window (page being read, 1 behind, 3 ahead;
pageInLoadingWindow unit-tested). Off-window pages keep their wrapper (aspect-ratio
placeholders from the first decoded page keep scroll geometry at full height) but drop the
bitmap. Numbers: open 959->422 MB, scrolled 414->405, ~5 pages in memory while reading.

Deliberately not changed (see RESULTS.md): shell (floor 377 MB, images were the cost),
react-query gcTime (already bounded per query), PagedView preload (small, needed for
snappiness), R8 off (documented APK-source reflection reason), posters (already
density-capped + near-viewport). Android inherits the renderer fixes (same web code);
on-device profiling needs hardware this sandbox lacks (no KVM).

## Session 2026-12-23 (part 16): the wedged WebView - one root cause behind "nothing fetches" (2b9f403)

User report: manga sources fetch nothing at all; the reader opens with no images, no back
button, takes the whole screen, and only a force-close escapes. Asked to "use the iOS UI/UX md
file" (NO SUCH FILE EXISTS - searched the tree, upload/, download/ and every file ever committed
in git history; the reply said so plainly and applied Apple HIG idioms directly) and to optimize
the whole app.

THE DIAGNOSIS (Android, where the screenshot's package name said the user is): every reader
image was served from shouldInterceptRequest, and EACH image fetch parks one of WebView's
request threads for the whole network transfer; the extension workers' synchronous bridge XHRs
(/_hibiki/bridge, BridgeQueue.await, 120 s) park those same threads. A chapter loads 5-6 pages
beside 2-4 bridge calls: the request pool starves, images never arrive, the sources' own calls
queue behind them - "nothing fetches", the app wedges, force-close. FilesServer's own header
already documented why intercepted responses are the wrong pipe (Chromium issue 40739128).

THE FIX: /_hibiki/image now rides the loopback NanoHTTPD server (one thread per request,
WebView's threads freed). ApkImageProxy.wrap() points at the absolute loopback URL when
FilesServer is up (loopback is a potentially-trustworthy origin - no mixed-content block; CSP
already allows http:; the resolver's setBlockNetworkImage lives on a headless capture WebView,
not the main one), the interceptor stays as the fallback when the server could not start. The
fetch core (source headers, cookie store, ImageStats, failures) is one shared fetchImage()
behind both shapes: WebResourceResponse and NanoHTTPD.Response. FilesServer is public now
(urlBase()). Windows packaging was verified sound (host + trimmed Java in extraResources) - the
delivered exe works the same path I live-tested.

READER STUCK-TRAP (both platforms): holdChrome - the chrome shows and STAYS while pages are
loading or failed (its back is the way out of a black screen; the hold-end runs the ordinary
3.5 s fade). A persistent faint back chevron keeps the top-left corner tappable even with the
chrome down; the chrome's X became the chevron it always meant (iOS). Webtoon pages get paged
mode's loading treatment (spinner over the reserved area, fade-in). Verified live in electron:
uncached chapter = spinner + top bar + back -> pages arrive -> chrome fades in -> out at 3.5 s
-> chevron remains; cached chapter opens straight into reading. (A one-time reload bounced
reader->title, unreproducible; the chevron makes it harmless. Not chased further.)

FOUND WHILE VERIFYING: the title page's back button rendered the raw key common.back - the
label lived under onboarding/detail, common never had one. Added en/ru/uk.

CI ITERATIONS (the Android compile+tests are CI-only - no SDK in the sandbox): 3b88dfc failed
javac - Kotlin object members are instance methods from Java; @JvmStatic on wrap/serve fixed
it. 8736445 failed two of the four new tests: the fake okhttp Response had no Content-Type
HEADER (okhttp doesn't derive it from the body; the proxy reads the header) and wrap() used
android.net.Uri.encode, not mocked in JVM tests - wrap now percent-encodes the unreserved set
itself. 2b9f403: both workflows green, FilesServerTest over a real socket with a swappable
fetcher seam (canned pages, 403 passthrough, file:// refused, wrap encoding/passthrough).

Gates: tsc, 377 web, 501 main. Delivered hibiki-3.4.0-2b9f403.apk/.exe. AGENT-STATE part 16 =
2b9f403.

## Session 2026-12-23 (part 15): the leftovers, found by driving the app again (f9e1b72)

User: "if there are things that are still left undone you may start with be it optimization or
refining stuff." The sandbox had been recycled (the whole hibiki/ tree wiped; download/ and
scripts/ survived) - re-cloned custom@1e9ee81, npm ci, JDK re-download, apk-host gradle rebuild.

THE REAL FIND of this round (live-driven, not read): the manga surfaces assumed chapter lists
arrive OLDEST-FIRST. Most sources scrape the site's newest-first listing (achymanga: 5,4,3,2,1) -
so "Continue" pointed at the newest chapter and the reader's NEXT pointed backward through the
story. orderChaptersForReading (src/core/api/chapterOrder.ts, +9 unit tests: newest-first lists,
"10" after "9" not after "1", scanlator ties keep source order, ONE unparseable number anywhere
leaves the source order untouched - a wrong order is worse than an assumed one) now runs once in
chaptersOf, both fresh and cached paths. Every consumer is fixed at once: title page list +
continue button, reader next/prev, chapter sheet.

Reader perf/UX round: chapters ride the SAME ["mangaChapters"] cache entry the title page uses
(10 min stale) - chapter turns no longer re-download the chapter list (proven live: one
getChapterList in the host log across a sheet hop; getPageList once per chapter). The
catch-to-[] in the reader's chapters query is GONE: a transient failure used to cache "empty
success" for ten minutes (the live test hit exactly this during the sqlite rebuild window).
Paged mode got the webtoon's page states (spinner while loading, retry on error - was a silent
broken <img>), whole-screen tap zones (Mihon behavior, not image-only), and m-auto instead of
justify-center so a taller-than-screen page scrolls from its top. Chapter sheet: 30 chapters
around the current + "show all" (a 1000-chapter title must not build 1000 rows on open). Paged
last-page-of-last-chapter turn: "That was the last chapter" toast instead of silence.

ENVIRONMENT NOTES this session burned time on, worth remembering:
- The recycled sandbox has 4 GB RAM (old one more): vitest main suite OOM'd ("Channel closed" =
  tinypool worker killed; threads pool shows the truth: "Killed") while two gradle daemons held
  1.4 GB. `apk-host/gradlew --stop` frees it; then --maxWorkers=2 runs the suite clean (501
  passed). apkHost.e2e tests skip without java on PATH (3 skips are normal locally).
- Fresh npm ci builds better-sqlite3 for NODE's ABI; the app needs ELECTRON's:
  `npx @electron/rebuild -v <electron version> -f -w better-sqlite3`.
- Synthesizing events against React: dispatchEvent needs bubbles:true (React 17+ delegates at
  the root), and a flash-then-interact eval must be two steps (React commits after the eval
  returns). Range inputs need the native value setter + BOTH 'input' and 'change' events.
- The app's host stdout lands in the app log at DEBUG: ~/.config/hibiki-desktop/logs/hibiki.log
  ("getChapterList() ok in Xms") - the cheapest live cache/call-counting probe there is.

THE CI FAILURE THAT WASN'T CODE (48a14be, both workflows, Typecheck step): .gitignore line 40
had a bare `core` (added abcf9e0 for crash-dump files, which land in the root as "core"). A bare
pattern matches ANY path segment - so it shadowed the src/core DIRECTORY: every already-tracked
file was fine (ignore rules don't apply to tracked files) but every NEW file under src/core was
silently skipped by `git add -A`. chapterOrder.ts never reached the commit; CI's tsc could not
find the module manga.ts imported. Root-anchored `/core` keeps the dump coverage; the files rode
f9e1b72 (both workflows green; delivered hibiki-3.4.0-f9e1b72.apk/.exe).

Gates: tsc -b, 377 web, 501 main (9 new). AGENT-STATE part 15 = f9e1b72.

## Session 2026-12-23 (part 14): the pages that could only 404, and the reader rebuilt around them (e3f3e9a)

User: manga source installs "feel heavy and lag", reading any manga "the pages dont load and the
whole reader experience is a mess"; asked for a professional rebuild, tests, and GitHub help.

THE PAGES (root cause, proven): the APK host returns every page as
`hibiki-apk-image://img?s=<source>&u=<url>` (the host's /image route fetches with the source's own
headers - Server.kt image()). The reader's pageSrc() only knew http/data/blob and FILE PATHS: the
proxied scheme fell to downloadFileUrl() → `hibiki-download://local/hibiki-apk-image%3A...` → the
downloads handler fs.realpath'd "hibiki-apk-image://…" as a FILENAME → 404 on every online page.
Nobody ever consumed the scheme (grep: only main's handler + the CSP test). Fix: readerPageSrc()
in lib/readerPage.ts - any schemed url passes through; one-letter "schemes" (Windows C:) don't;
unit tests cover the proxied url, drive letters, bare paths.

LIVE PROOF (the whole chain, in the real app): `npx vite build` then `electron . --no-sandbox
--remote-debugging-port=9333` with `HIBIKI_JAVA=/tmp/jdk21/bin/java` (locateApkHost: dev resolves
the host from <appPath>/apk-host/build/install + HIBIKI_JAVA/JAVA_HOME) and DISPLAY=:99 Xvfb.
Skip onboarding via localStorage "hibiki-ui" version: 2. Install through the app's own IPC
(window.hibiki.sources.install(marketplaceExtension, repoUrl) from CDP eval - the marketplace UI
itself was showing a stale persisted repositories query). Then open
#/read/<enc source>/<enc manga>/<enc chapter>: pages decode 1100x1564 via the scheme, icons load,
ArrowRight pages the webtoon (scrollTop ~one page), 'm' flips to paged (1 img, decoded), page turns,
Escape exits to the title. NOTE: better-sqlite3 is compiled for ELECTRON's ABI - `ELECTRON_RUN_AS_NODE=1
electron -e` is how to query the app's sqlite from the shell; plain node fails (that was the old
"DLOPEN" mystery, not a real app bug).

THE READER REBUILD (read.$sourceId.$mangaId.$chapterId.tsx, Mihon's ReadingMode/ReaderPreferences
from mihonapp/mihon as the behavior reference): webtoon resume (was ignored), chrome page counter
(was hardcoded "1/N"), unmount progress write (webtoon saved page 1 - the state it never updated),
all three fixed via one currentPageRef; per-page retry states; paged fit modes (screen/width/
height/original) + preload ±3 with decode(); chapter sheet with read ticks opening on the current
chapter; page scrubber; chapter prev/next in chrome for BOTH modes; end-of-strip Next chapter
button; fullscreen (f); webtoon keyboard paging; direction-aware turns that never mirror art.
i18n keys added to en/ru/uk (reader.chapterList/fullscreen/pageScrub/readingMode/direction/
fitTitle/fit*/currentChapter + common.retry).

PERF: install+conversion measured live at 1.3-2.5s per extension (achymanga 2.52s, mangadex 2.06s,
mangamillion 1.31s, weebcentral 1.43s including the GitHub download) - fast here; Windows AV
scanning is the user-side multiplier and out of reach. The verify loop (forName true) STAYS:
it is the mechanism that catches verifier-rejected constructors (the part-12 Windows bug class);
CI's SamplesTest.verifyAll re-proves it per fixture. The real app-side win: root.tsx's boot
activity ping now filters out apkm: sources (manga sources cannot answer pingOnline - "Manga
sources do not support pingOnline()" - so a big multi-source install meant 100+ guaranteed-error
host round trips every launch; most of the "heavy the moment I added manga sources" feel).

Host route reminder: /source/<id>/<method> uses getChapterList / getPageList (NOT chapters/pages);
search body is {"request": {...}}, chapters {"titleId"}, pages {"titleId","chapterId"}; the host
only installs from https URLs (keiyoushi prunes old releases - resolve current ones via the GitHub
API releases?per_page=100; fixtures in apk-host/apk-fixtures/ are the stable copies).

Gates: tsc -b, 377 web (49 files, +readerPage tests), 492 main. CI green (e3f3e9a, both workflows).
Delivered hibiki-3.4.0-e3f3e9a.apk/.exe.

## Session 2026-12-23 (part 13): manga stops being a mode, and the not-opening report (9e3779b)

User: "the app on my pc isnt even opening now and about the manga page it isnt even needed cause
the home page and the catalog will be used for manga and anime both."

NOT OPENING: `git diff --stat 8410d3f fcf2251` = Kotlin host + test + workflow + fixture APK only -
the exe's Electron/TS side is byte-identical to the build that ran on their PC. Boot path audited:
createWindow() runs unconditionally inside whenReady; the host's boot start is fire-and-forget with
failures only logged (src/platform/electron/apkHost.ts); second-instance restores/focuses a window.
The REAL app was booted here to be sure (Xvfb :99 + `npx vite` spawns the plugin's electron; verify
with `ps aux | grep electron`, drive it via `--remote-debugging-port=9333` + `agent-browser --cdp
9333`): window opens, sidebar renders, catalog renders. Most probable user-side causes remain
environmental: AV/SmartScreen on the fresh unsigned exe (new hash each build), a stale hibiki.exe /
java.exe process holding the single-instance lock with no window, or a corrupted 158MB download.
Recovery steps given to the user (kill leftovers in Task Manager, re-run the installer; logs live in
%APPDATA%/hibiki/logs). No code fix was possible from here - nothing in the shipped TS differs.

THE MANGA PAGE: what they saw was the CATALOG's Anime|Manga toggle (uiStore.browseKind) switching to
MangaCatalogBody - a whole second page-shaped body with its own picker, heading, and query, plus
sources.tsx's selectSource flipping the kind on every manga source selection. Removed the mode
entirely (9e3779b): one CatalogBody; pickBrowsingSource() in lib/sourceKind.ts (anime slot, then
manga slot, then first anime, then any - unit-tested as the rule); sources.tsx selectSource writes
ONE browse source of either kind (manga slot kept in step for the search page); GenreChip and the
catalog intent effect switch the catalog to the intent's source; browseKind deleted from uiStore
(a stale persisted value is simply ignored - zustand keeps unknown merged keys, nothing reads it);
MangaSourcePicker.tsx deleted. Home was already mixed (its manga continue-reading row).

preview-mock.js (public/, referenced unconditionally by index.html) shipped in every apk and exe
against its own "TEMP: delete before committing" note. Harmless in-app ONLY because contextBridge
globals are read-only (the plain-script assignment silently fails) - but it replaces the whole API
anywhere else, which is why browser-preview attempts kept dying ("destroy is not a function": its
Proxy answers every property with a promise, and any effect that returns hibiki.X() hands React a
non-function cleanup). Deleted the file and the script tag; the apk's index.html verified clean.

Visual verification path that finally worked: `npx vite build --outDir X`, serve with
scripts/spa-preview-server.py (SPA fallback to index.html), inject an EXTERNAL mock script
(CSP: no inline script - the built meta CSP is why theme-init/splash-init are files) that
Object.defineProperty's window.hibiki; onboarding must be skipped by localStorage "hibiki-ui"
with version: 2 (zustand persist discards other versions); agent-browser --session <name> for a
fresh non-CDP context. The dev-server path (vite + its electron plugin) needs DISPLAY (Xvfb :99;
xvfb-run itself fails: no xauth) and dies across Bash calls - background processes do not survive
between tool calls unless started with run_in_background.

## Session 2026-12-23 (part 12): the Windows "could not initialize class b" - reproduced, fixed, guarded (fcf2251)

Sandbox recycled again (repo re-cloned from GitHub custom; /tmp/jdk21 = a re-downloaded Temurin 21,
gradle needs JAVA_HOME + -Dorg.gradle.java.installations.paths=/tmp/jdk21; the Debian JDK is rejected
by gradle 8.14 toolchain detection). The repo's apk-host/apk-fixtures/ is git-tracked - that is where
mangadex/mangamillion/weebcentral/missav come from; the host-live-manga.sh pattern (a `sleep N |
java ...` pipe holds stdin open, or the host exits on EOF) is how to run it by hand.

The user's Windows error ("Failed to load: ... NoClassDefFoundError: could not initialize class b")
reproduced EXACTLY: POST /source/apkm:<id>/filterCatalog on cinblue returns "needs something the app
does not provide: Bad local variable type ... g2.<init> ... @3: aload_3". g2 = a Filter$Select
subclass (R8 default-package class). Chain of causes, all three required:
1. dex2jar wrote the forwarding ctor's loads from DEX REGISTER indices, not descriptor parameter
   slots (aload_3 where slot 3 is an int param; a load of slot 6 in a 5-param method).
2. JarFixer's verify loop used Class.forName(name, FALSE) - the JVM verifies method BODIES only at
   class initialization or first call, so the loop never saw the failure (proved with a 15-line
   repro: forName(false)+declaredMethods+getDeclaredConstructors = silent, forName(true) = VerifyError).
3. parameterTypes() double-counted array params ('[' plus its 'L' element) - the forwarding-ctor
   repair computed a 6-slot layout that matched the broken body and returned already-correct.

Fixes: repairForwardingConstructor (rebuild a pure super-forwarding ctor from its own descriptor
when the verifier says "Bad local variable type"); parameterTypes array handling (one 'L' per array
param, any depth); the verify loop initializes classes in a throwaway loader (static-init failures
match no repair pattern and the loader is discarded, so nothing is remembered as broken); the
SamplesTest suite verifies the same way (its old link-only verify was structurally blind to body
defects - the fixtures rode through green while real installs failed). cinblue joined the fixtures;
the windows workflow resolves the keiyoushi fixtures from the repo INDEX at run time (the pinned
820900c-0 release tag 404s now - keiyoushi rotates release assets; index:
raw.githubusercontent.com/keiyoushi/extensions/repo/index.json, extensionList.extensions[].resources.
apkUrl). CONVERTER_VERSION 4 -> 5: repairs changed under 4 more than once (015e6be changed the
ground-truth pass without a bump), so a user's data dir kept serving jars made by older repair code
through every app update - the bump flushes them all.

Proof, live on the rebuilt host: install cinblue -> filterCatalog answers the real sort options and
Select filter; latest/search unchanged; the whole host suite green with six fixtures (cinblue,
mangadex 62 sources, mangamillion 108, weebcentral, missav, achymanga). The user's "the manga page
is still there" reading: the desktop sidebar has no manga entry (it is the catalog's Anime|Manga
filter, as designed); what they saw was that view still failing to load.

Android is untouched by all of this (it loads the extension's dex natively - no conversion); the
Android-side fix from part 11 (okhttp side-module pins) rode along in 8410d3f.

## Session 2026-12-22 (part 11): the screenshot named it - a version pin, and invisible transitions (4254eae)

Sandbox was RECYCLED between sessions: /home/z/my-project/hibiki vanished (only download/,
scripts/, skills/, upload/ survive). Re-cloned from GitHub custom (scripts/restore-hibiki.sh
rebuilds only the PRISTINE base + playback patches - it predates parts 1-10, do NOT use it).
npm ci takes ~4 min fresh; gradle/SDK caches are gone too, so Android/gradle verification is
CI-only now.

The user's screenshot (VLM-readable via `z-ai vision -i <file>`) showed Cin.blue failing with
"Failed resolution of: Lokhttp3/brotli/Brotli" - grepped the DELIVERED APK's dex: zero
okhttp3/brotli/Brotli classes. Root cause: android/app pinned okhttp-brotli (and
dnsoverhttps) 4.12.0 against okhttp core 5.3.2; keiyoushi templates reference the 5.x-only
okhttp3.brotli.Brotli object (4.12 ships BrotliInterceptor only - verified against both
jars). Fix: pin all OkHttp side-modules to 5.3.2. Guard: HostApiLinkageTest on BOTH the
Android app (java) and apk-host (kotlin) asserts every compileOnly-contract class resolves
(brotli both eras, DoH, zstd, brotli-dec, injekt=uy.kohesive.injekt, rxjava1, serialization,
nanohttpd, jsoup). Android's test runs in CI (:app:testReleaseUnitTest).

Transitions "there isn't even a transition animation": two compounding causes in usePage-
Transition - (1) a tab's FIRST visit of a session skipped the animation entirely (shownPages
WeakSet), and most early taps are first visits; (2) later visits were a 160ms 40%-opacity
fade = imperceptible. Now: first visits animate; tabs do a Material fade-through (opacity 0,
translateY 10px, 260ms); detail pages keep the directional slide; reduced-motion = pure fade.
VERIFIED in mobile layout (index.html class="mobile" + Xvfb 390x844 + getAnimations()
sampling after real tab-bar clicks): every switch runs a 260ms animation on the page box
(box "/catalog" etc. in the dump). Same trick works for any future "I see X" report - DOM
dumps and animation counts are the sandbox's eyes.

"Crashing the app" on manga sources: install/plugin paths are fully guarded (run() catches
Throwable; ApkExtensionStore is in-app file ops). One real process-killer found: ApkImageProxy
ran with catch(Exception) on a WebView request thread - an Error (OOM on a huge page) took the
whole app down; now catches Throwable. quickjs (JavaScriptEngine) is timeout+use-guarded per
call. If a crash persists on a device, the next lead would need logcat or a repro step - ask
WHICH action dies (install? open catalog? open a chapter?).

CI follow-up (same session): the first push of the linkage tests went RED on both sides - the
tests asserted two classes that never existed. The null2264 injekt fork declares Injekt as a
top-level Kotlin PROPERTY (getInjekt()/setInjekt() on InjektKt; extension bytecode calls those
accessors, then InjektScope's methods - there is NO uy.kohesive.injekt.Injekt class), and
nanohttpd's org.* is the Maven GROUP id while the package stays fi.iki.elonen. Correct FQCNs:
uy.kohesive.injekt.InjektKt, uy.kohesive.injekt.api.InjektScope, fi.iki.elonen.NanoHTTPD.
Found by reproducing the host test locally (gradle needs JAVA_HOME=/tmp/jdk21 - a downloaded
Temurin 21; the sandbox's Debian JDK is rejected by gradle 8.14 toolchain detection, and
gradle toolchain auto-download is not configured). Also hardened the windows fixture fetch
(--retry-all-errors: the flake was a connection-level failure, which --retry alone misses).
Delivered 8410d3f: APK dex contains Lokhttp3/brotli/Brotli (the class Cin.blue could not
resolve), exe asar carries the build id + fade-through, host jar dir has okhttp-brotli-5.3.2.

## Session 2026-12-22 (part 10): the second "nothing changed" round - three real bugs, not a stale install (4d3ff55)

User reinstalled caea715 clean (old app deleted first) and STILL saw all three symptoms - so
this time they were properties of the app itself, not the binary:
1. MANGA NAV ENTRY: a4bc788 kept a Manga item in the sidebar/tab bar as a "mode switch"; to the
   user that IS the manga page still being there (they were right - the nav still said Manga).
   Removed everywhere: sidebar + MobileTabBar have no manga entry; home always renders the one
   anime body (which already carries the manga continue-reading row); the kind is chosen by an
   Anime|Manga pill INSIDE the catalog page (uiStore.browseKind drives it; sources-page picks and
   manga detail routes unchanged). home.tsx's MangaHomeBody deleted (~140 lines).
2. TRANSITIONS: usePageTransition returned early on prefers-reduced-motion - Windows turns
   animation effects off on its own for some users/configs, so every build hard-cut for them
   regardless of the 8cd2070 polish. Reduced motion now forces the FADE path (opacity only, no
   translateX) for every transition instead of none.
3. SOURCES ERRORS (best theory): AV first-scan of the unsigned trimmed java.exe takes >45s,
   fired exactly when a first install click spawned the host, timed out with an EMPTY tail (so
   caea715's enriched error looked the same as the old one). START_TIMEOUT 45s->120s + ApkHost-
   Process.warmUp() at platform creation (spawn at boot; failure logged, next call retries).
   CI now proves the pair a user runs: testOnBundledRuntime existed but NO workflow ever invoked
   it (stale apk.samples path fixed to mirror the test task); plus a real-spawn step that boots
   MainKt on the trimmed runtime and greps READY on windows-latest.
Dev-tool note: DOM-dump verification of the UI worked well (Electron + Xvfb + executeJavaScript
dumping sidebar/buttons/innerText as JSON; capturePage PNGs died with the GPU process - this
sandbox has no GPU). The temporary hook lives in main/index.ts ONLY while running - reverted
before commit (never ship it: it is gated on HIBIKI_SNAPSHOT_DIR but is throwaway).

## Session 2026-12-22 (part 9): "nothing changed" - the exe was proven right, builds now identify themselves (caea715)

User report: installed the final build, "nothing changed at all" (harsh transitions, manga
page still there, manga source installs error). Verification chain, every step checked:
the final exe IS the current app - py7zr-split the NSIS payload (signature scan, scripts/
verify-exe.py), grepped resources/app.asar for 8cd2070's `.press` CSS marker (present), and
every CLASS FILE of the packaged apk-host jar is byte-identical to a HEAD build (only PEMs
differ: CRLF from the Windows checkout). No GitHub Releases exist, so the updater cannot
have downgraded anything. Conclusion: a stale install on the user's machine, undetectable
because EVERY artifact was "hibiki 3.4.0".

Fixes (caea715):
1. BUILD ID: scripts/buildId.ts ("<short sha>-<day>", HIBIKI_BUILD_ID env > git > "dev"),
   baked into both vite configs (`__HIBIKI_BUILD_ID__`, typeof-guarded like the AniList id),
   shown in Settings -> Data as "hibiki 3.4.0 (<sha>-<day>)", and stamped into the installer
   filename via electron-builder `${env.HIBIKI_BUILD_ID}` (the workflow writes GITHUB_ENV
   before the build, so the vite define and the filename see the same string).
2. Host startup errors carry their cause: the spawn's timeout/exit messages now append the
   tail of what the host printed (stderr kept to 1 KB, message to 360 chars, one line) - a
   screenshot now says WHY it failed.
3. The Manga nav entry is a MODE SWITCH by design (a4bc788) - it lands on the same home/
   catalog with the manga body. Not a regression; explain, don't "fix".

Sandbox lesson: test:main died with tinypool "Channel closed" 4x after heavy work - NOT a
code regression (clean HEAD crashed too, back-to-back). Cause: orphaned `node (vitest 2)`
workers from crashed runs (1.9 GB RSS combined) plus gradle/kotlin daemons (1.1 GB) on the
4 GB box. `ps aux --sort=-rss` then kill them before blaming the tree. Also /tmp/my-project
is a RAM-backed tmpfs scratch - earlier sessions left 3.1 GB in it.

## Session 2026-12-22 (part 8): audit doc escaped .gitignore + artifact provenance + transition polish (50ac9e2, 8cd2070)

1. The audit write-up (docs/AUDIT-2026-12-22.md) was never actually in the repo: .gitignore's
   `docs/*.md` silently swallowed it while the commit message claimed it. Force-added in 50ac9e2.
2. Artifact provenance, verified not assumed: the download/ exe is CI's cbefcfe
   windows-installer build (artifact size 158,391,261 vs file 158,382,409 - zip overhead);
   apk-host/build/libs/apk-host.jar (16:16) byte-identical to a fresh `--rerun-tasks` build from
   HEAD, so the exe's host jar IS the ground-truth fix; the download/ APK is a local debug build
   of the same source (CI's assembleRelease is the 9.68 MB one). Gates at HEAD: tsc 0, renderer
   368, main 492+3 skipped.
3. TRANSITION POLISH (8cd2070), per the Apple "fluid interfaces" brief the user supplied:
   usePageTransition was mobile-only (desktop hard-cut between pages) and restarted interrupted
   transitions from the canned edge frame instead of the page's live value. Now: desktop plays
   the same fade/slide pair; a mid-flight reversal reads getComputedStyle BEFORE canceling the
   running animation, so the new one starts from the actual on-screen opacity/translateX
   (computedTranslateX parses matrix/matrix3d). Reduced-motion gaps closed: BottomSheet's
   spring/LEAVE collapse to no-travel (scrim fades still carry it), Modal cross-fades, SheetBody
   release snaps. Press feedback: `.press` utility (globals.css) on AnimeCard's Link - a
   compositor-only scale(0.97) on :active, tween dropped under prefers-reduced-motion.
   The sheet already had velocity handoff + rubber-band + symmetric exit - left as built.

## Session 2026-12-22 (part 7): the timeout + the packaged-class audit (a9ed4b6, 015e6be)

User report: on the new Windows build every install answered 'The APK source host did not
start in time', and the app felt heavy and slower to start. The audit's findings (full
write-up: docs/AUDIT-2026-12-22.md, mirrored to download/):

1. THE TIMEOUT (a9ed4b6): the host printed READY only after ApkHost's constructor loaded and
   converted EVERY installed extension. CONVERTER_VERSION 3->4 invalidated all caches, so a
   real install re-converted for minutes inside the 45s ready window - killed mid-conversion,
   cache never completed, every start repeated it. Fix: READY when the server listens; first
   load on a background thread (ApkHost.awaitLoaded, routes await); cast pass over all
   classes again (it must - an unrepaired class can still carry the fused-receiver bug).
   StartupTimingTest pins: construction 0 ms, first load 4.6 s once, warm ~50 ms.
2. SamplesTest only PRINTED verify failures (asserted loaded>0) - a whole family rode green.
   Now any verifier rejection fails the suite; fixtures grew to 5 (MangaDex, MangaMillion,
   WeebCentral added - CI links every class of all five per build).
3. THE PACKAGED-CLASS HOLES (015e6be) - the real reason manga sources "fetched nothing" for
   extensions with packages (MangaDex!): baksmali escapes packaged names to dashed files, so
   DexGroundTruth never paired them; the cast pass's in-memory loader looked up dotted keys
   against slashed entry names, silently skipping every packaged class; the byte-walk decoder
   missed opcodes 0x09-0x0f and the class-file parse skipped field attributes by 2 bytes.
   Plus: <init> never resolves via superclass (NoSuchMethodError at runtime), allocations
   pair through paired ctor calls with an open-allocation stack (R8 interleaves IOException
   with the StringBuilder formatting its message), and synthesized ctors chain transitively
   up the superclass chain (j extends t1, both without ()V).
4. LIVE PROOF: five extensions installed from real keiyoushi URLs - MangaDex 62 sources,
   MangaMillion 108, WeebCentral 1, AchyManga 2, MissAV 1; every class links; a live
   AchyManga 'latest' over HTTP returns real titles with covers. (Search on niche terms can
   legitimately return [] - latest is the home's path.)
5. Mochiku studied (clone preserved at ../mochiku in the workspace): a Komikku/Mihon fork -
   all parsers and extension sandboxes are upstream Mihon's; nothing to port; the sources
   are the same APKs we run. Token cannot host a second GitHub repo (mochiku-mirror exists
   empty; user can push it themselves).
6. Renderer + main-process audit: no regressions (the 3.4 MB chunk is the anime4k worker,
   off the startup path by design; entry 888 KB; worker warm-up already deferred to
   did-finish-load).

Gates at push (cbefcfe): host 93/93 (5 fixtures, live install flows), tsc 0, renderer 368,
main 492. host-smoke.sh + host-live-manga.sh in scripts/ reproduce the packaged spawn and
the live manga round trip.

## Session 2026-12-22 (part 6): manga fetching + unified pages + big-file stutter + tappable tags (f760257)

1. MANGA SOURCES FETCH NOTHING - FIXED (ffe9346). Reproduced with the real AchyManga
   (Mihon) fixture: 7/75 classes failed the JVM verifier. Root causes: dex2jar writes the
   WRONG OWNER for a new/invoke (dex's `new ArrayList` -> `new m1`); the invented-type
   renames (t1->Object) clobbered REAL classes named t1; R8's base-class ctor refs
   (new q1 + Object.<init>) are invalid JVM; fused-register receivers merged to Object;
   one athrow of a StringBuilder. JarFixer now baksmalis the apk (DexGroundTruth.kt),
   aligns each method's reference events (allocations pair via their consuming <init>
   descriptor - the converter MOVES them, order-pairing swaps them!), restores owners where
   the converted reference does not resolve, renames skip real jar classes, ctor calls are
   normalized to the allocation's class (synthesized when R8 inlined it), and a final
   JVM-oracle pass links each class and inserts a receiver checkcast (or a Throwable cast
   before an athrow) at the exact bci the verifier names (byte-level offset walk in the
   encoded code - never patch by owner-matching alone, a wrong cast once hit `this`).
   CONVERTER_VERSION -> 4. SamplesTest now also exercises mangaAdapters and runs on CI
   (fixtures fallback). MissAV 1/1 + AchyManga 2/2 sources, 92/92 host tests.
2. Mochiku researched: sky4302/mochiku = Komikku fork (README credits Komikku/TachiyomiSY/
   Mihon for ALL parsers + extension sandboxes; its additions are UI). No custom scrapers
   exist to port - the sources ARE the Mihon extension APKs, which we run.
3. SEPARATE MANGA PAGES REMOVED (a4bc788): one home + one catalog, a persisted
   uiStore.browseKind decides the body; sources-page selection and the nav's Manga tab
   (now a mode switch) set it. Mobile tab bar: manga tab lights under manga routes.
4. 3-4GB VIDEO STUTTER (6cb70bd): the desktop hibiki-download:// handler answered open-ended
   Range (bytes=N-) with the whole rest of the file - the exact shape Android's FilesServer
   proved stutters; ported the scaled cap (size/40, 3-16MB) to main/downloadRangeCap.ts
   (tested). Subtitles correlate because cues drive extra seeks/time updates.
5. TAPPABLE TAGS (f760257): GenreChip fell dead when no genre filter matched by name;
   now falls back to a query intent (text search of the same source), both catalog bodies
   consume it with a dismissible Results-for-tag chip. en/ru/uk.

JS gates at push: tsc 0, renderer 368, main suite green.

## Open items / known limits

- Upstream `040b2bcf` (AniList imports) unmerged — nothing needs it yet; merge when the user
  asks for an upstream feature.
- The in-app "AI agent" idea (see final reply this session): rejected as an in-app feature —
  the honest answer is that THIS file + the merge playbook is the working version of that idea;
  an LLM inside the APK would be slow, costly, and worse at merges than a fresh agent session
  reading this file.
- keiyoushi's index is 1.8 MB and 1733 extensions; the sources page progressively pages its
  list, so this renders fine. If a future repo is 10× bigger, revisit.
- In-app "remove repository" uses the saved URL's exact spelling; sibling spellings dedupe in
  `repositoryKey` on add, so a re-add under another spelling is refused (correct), but an
  existing duplicate from before this fix could remain — harmless (first-to-list wins).

## Session 2026-12-29: the foundation decision

The user reviewed the app's direction and **rejected the 43 commits `custom` gained after the
2026-12-24 APK build** — sessions parts 17–33's later work (branding row, wallpaper, jelly
sliders, liquid glass, UIBrik component wiring, the a11y/contrast raises, the quality-campaign
scanners) — in their words, it made the app worse. This branch, **`foundation`, cut from
`f14ddf0`** (proven: the delivered APK is byte-identical to that commit's `android-apk` CI
artifact), is the app's baseline from now on. Rules for every future session:

1. **Do NOT merge, rebase onto, or cherry-pick from `custom` newer than `f14ddf0`** (or
   `ui-audit-fixes`, which sits on top of it) unless the user asks for a specific change by
   name. `custom` stays untouched as the historical record; it is not the working branch.
2. All new work lands on `foundation`, in small commits, never breaking what works.
3. The working agreement is the updated AGENT_QUALITY_GUIDE (kept in the Tempuru workspace
   repo): Phase 1 = audit of the foundation with no code changes, approval before any fix;
   section 4A (layout integrity: nothing clipped, overlapping or out of place) is part of
   every task's loop and the release gate.
4. The user's goal, in their words: take *this* app and "make it better next" — improve the
   12-24 state, do not import the rejected line.

## Session 2026-12-29 (part 34): Phase 2A opens — the design system, the measuring stick, the first fixes

The user approved Phase 2 with directives: work from unslop + impeccable, use shadcn-style
components, VERIFY geometry by calculation (the agent cannot see images), page by page,
tested before push, Android first then desktop. Reference repos cloned and READ at
unslop@86c7e48 (nine-pass redline method + tokens.md values) and impeccable@627cccb (craft
floor, layout playbook, android rules, DESIGN.md spec). Both live in the sandbox workspace
(reference/), not the repo.

1. **DESIGN.md** (27710be): the design system captured from the actual code per impeccable's
   `document` scan mode — canonical sections, normative YAML frontmatter, Named Rules (Cover
   Art, One Accent, Same Card), binding Do's/Don'ts (11px floor, 44px targets, tokens only,
   z-order scale). Values are the code's real values. All UI work answers to this file now.
2. **The geometry sweep** (workspace `scripts/geometry-sweep.mjs` + run-geometry.sh): boots
   the app under Xvfb, drives onboarding, installs real MangaDex + AniLiberty sources, then
   per route × width measures EVERY visible element (checkVisibility-filtered, so the
   persisted hidden pages don't pollute): viewport escapes (only unclipped ones — carousel
   slides and scroller content are by design), same-layer interactive overlaps (fixed chrome
   and modals over content excluded, with hit-test winner recorded), clipped one-line text
   (SVG text and sr-only excluded), touch targets <44px, tiny text <11px, plus open/close
   probes on aria-expanded/haspopup controls. One variant per fresh boot (mobile-360 first).
   The watch route survives fine when NO screenshots are taken — the wedge is the compositor
   surface copy, not video playback.
3. **First fixes** (072a246, 618f652): the 8 unnamed background-theme preset swatches now
   carry names (axe critical button-name x8 → 0; locale keys ×3); 17 sub-11px sites raised
   to the floor with their too-small pills grown to 18px; update buttons + WatchFrameCard
   badge emerald-500→700 (≈2.8:1 → 5.5:1); profile's muted/60-70 rows → full muted (phone
   axe color-contrast x8 → 0). Gates: typecheck 0, web 377, main 501+3 skipped (3 more ran
   than baseline — the apk-host JVM exists in this sandbox now; same 504 total), builds green.

**BASELINE NUMBERS THAT STILL STAND (the next page-by-page work, phone width):**
catalog's filter controls are the worst touch-target cluster (filter/sort buttons 36px,
chips 28px, the collapsible section headers a mere 16px tall, search 40x40), the update
sheet's buttons are 20px tall, profile stat rows 34 targets <44. That + the sources page is
Phase 2A's next task: bring every phone control to the 44px floor without wrecking the
density (impeccable android: 48dp where possible, 8dp apart).

NOT pushed: the token still cannot write Grimwore (403, fine-grained PAT scope). Local
commits: 000eda7 (decision) → 27710be (DESIGN.md) → 072a246 (names) → 618f652 (legibility).
Phase 2B (desktop) comes after 2A's pages pass the sweep at 360/390/844-landscape.

## Session 2026-12-29 (part 35): the phone touch floor, the mojibake file, a clean sweep

Phase 2A continued (commits d91d195 → 788f9fa):

1. **THE MOJIBAKE FILE** (d91d195): the anime route carried double-encoded UTF-8 AND NEL bytes
   that made every text tool treat it as BINARY - repo-wide greps had been silently skipping it
   (which is why its three text-[10px] sites survived the legibility batch). Repaired by iterated
   latin-1→utf-8 decode. REAL BUG FIXED WITH IT: GENERIC_EPISODE_TITLE's Cyrillic branches were
   mojibake, so Russian/Ukrainian "Эпизод 5" never matched the generic-title pattern. LESSON:
   verify grep's file coverage (grep -c on a known word; `file` shows "NEL line terminators") -
   a silently-skipped file makes every "repo-wide" claim a lie.
2. **THE TOUCH FLOOR** (36652b7 + d2529b1): every phone control ≥44×44 - toolbar icons 36→40/44,
   chips/pills to 44, text rows get invisible 44px hit boxes (min-h-11, no visual change), the
   Switch restructured to a 44×44 target around the unchanged 40×24 track, the year stepper's
   15px ± column hidden on mobile (the dual-range slider beside it is the touch surface;
   desktop keeps the stepper), sliders' host rows 44 tall.
3. **THE ERROR SCREEN** (788f9fa): TanStack Router's default error component caught in the wild
   at 9.6px - replaced with the app's own (tokens, 44px floor, real retry, collapsible details,
   en/ru/uk).
4. **RESULT - the geometry sweep is clean at every phone size**: 320, 360, 390, 844×390
   landscape - all 14 routes, zero unclipped escapes / same-layer overlaps / clipped text /
   sub-44 targets / sub-11px text. The catalog route is scanned with the filter sheet open too.
   Gates at every commit: typecheck 0, web 377, main 501+3 skipped, vite build green.

The sweep script (workspace scripts/geometry-sweep.mjs) now knows all six widths; desktop
baseline (768/1280/1920) is Phase 2B's opening measurement. STILL NOT PUSHED (token 403).

## Session 2026-12-29 (part 36): Phase 2B - the desktop floor, all widths clean

The new token pushes Grimwore (the old one could not). Phase 2A's stack went up first, then
the desktop pass (commit 1b022eb):

1. **Per-layer thresholds, honestly classified** - the sweep now holds page controls to 40px
   (the guide), nav rows + window chrome to 32 (unslop's dense-navigation spec; the sidebar's
   bottom group and the library sections became real <nav> landmarks, aria-labelled), slider
   inputs to a 24px band (Chrome native is 16-21), chips to 32dp (data-density="chip" markers
   on FilterChip/GenreChip/the site link), stepper halves to 20 (data-density="sub").
2. **The fixes**: titlebar nav 24→32 + update pill 28→32 + watch back→40; the filter drawer's
   footer/close/FiltersControl →40 (close also localized - it was hardcoded English); episode
   view toggle (BOTH routes - the manga one was missed first pass) + sort/download toolbars
   →40; theme segmented 28→40; the hero carousel's dots were 6px-tall BUTTONS → 40x40 hit
   boxes with the bar inside; hero description toggle 16→40; manga back link 20→40; profile
   change-banner 32→40; year stepper host 44 (input 42); dual-range band 24; filter search
   inputs 40.
3. **RESULT**: geometry clean at 768 / 1280 / 1920 AND the phone sizes re-verified clean after
   the shared-component changes. Full matrix green: phone 320/360/390/844x390 + desktop
   768/1280/1920, every route, zero findings of every check. Gates at every commit:
   typecheck 0, web 377, main 501+3.

Open for the next session: unslop's visual passes beyond geometry (spacing rhythm, color
audit - needs the impeccable detector or eyes), the guide's content-cap decision (1440px cap
vs the incumbent fluid grids - ASK THE USER), the queued P0s (migration heal, updater
consent), CI runs for the pushed commits.

## Session 2026-12-29 (part 37): CI verdict on the pushed work - android green, windows has a PRE-EXISTING live-network failure

Both workflows ran on the foundation pushes. android-apk: GREEN on 725e7e2 and 1b022eb.
windows-installer: RED on both - and it is NOT the UI work:

1. git diff f14ddf0..HEAD over apk-host/.github/android is EMPTY (the UI commits touched
   only renderer/main/locales).
2. The failure is SamplesTest > "every sample loads and creates its sources()": the committed
   mangamillion fixture (12-23) does a LIVE filter fetch; the stack runs through
   ClearanceInterceptor (a Cloudflare CHALLENGE answer) into the extension's converted class
   `j`, which calls kotlinx.coroutines.BuildersKt.runBlockingK$default.
3. Verified from the actual jar: coroutines 1.10.2 (what the host bundles) has runBlocking and
   runBlocking$default - NO runBlockingK. The converted jar's reference is broken (converter
   artifact on a path only reached under challenge). Android is green because it runs the
   original dex - the dex->jar conversion is desktop-only.
4. The same host code was GREEN on 12-24: the delta is the live network (MangaMillion's site
   now challenges datacenter IPs), which is what exercises the broken path. Same family as the
   known open item ("MissAV's dex still trips a JVM-verify corner on the Windows runner").
5. Local reproduction blocked: the sandbox's route to plugins.gradle.org went flaky (303s)
   after working earlier - infrastructure, not code.

DECISION OWED (user): (a) a focused JarFixer/converter task to repair the runBlockingK
reference family (crown-jewel territory - deliberate work, own session), or (b) accept
android-green / windows-red as documented pre-existing until then. Do NOT weaken the test.

## Session 2026-12-29 (part 38): offline E2E - three real bugs found live, all fixed; the downloads pipeline proven end-to-end

The live offline E2E (install real MangaDex APK + AniLiberty JS sources, download a real
chapter AND a real episode, then relaunch with every network path dead) found what unit tests
could not:

1. APK manga page downloads were broken at the SOURCE CONTRACT level. The MangaDex extension
   parks a bare "/data/..." path in Page.imageUrl and a "<host>,<refresh-url>,<ts>" composite
   in Page.url, building the real address inside imageRequest() (verified by disassembling
   the installed jar: the returned request is baseUrl + imageUrl, with a TTL-refresh fetch
   inline). The adapter read the fields directly, so downloads died instantly ("Failed to
   parse URL from /data/..."). Fixed in ApkMangaSourceAdapter.pageList: absolute imageUrl ->
   imageRequest(page).url (the client half of the HttpSource contract) -> page.url as the
   last resort. The imageRequest branch MUST come before the page.url-http fallback: the
   composite also starts with "https://", and handing it to the host is a comma-stuffed host
   that dies at DNS (observed as HTTP 502 from the host's image proxy). HttpSource's stub
   imageRequest was `protected`; the real Aniyomi API is public (the ext's own override is
   `public final` - a Java override cannot widen visibility), so the stub is `open fun` now.
2. One 429/502/503/504 answer killed a whole episode download (a 143-segment stream died at
   0% on a single gateway blip). retryTransient (two retries, 3s/9s) now wraps HLS segments,
   DIRECT_MP4 range chunks, playlist/subtitle fetchText and manga pages - the piece-level
   seam downloadParallel already guarantees whole-or-nothing.
3. The first "watch passed offline" was a FALSE PASS: Network.emulateNetworkConditions only
   cuts the renderer, and streams ride IPC through the still-online main process. The real
   offline phase now maps DNS to ~NOTFOUND for the whole Chromium stack AND neutralizes the
   apk-host JVM (pkill + HIBIKI_JAVA=/bin/true - a nonexistent path would NOT do: discovery
   falls through JAVA_HOME and PATH to a real java and resurrects the JVM with live system
   DNS; observed: a chapter list fetched "ok" 6s after the pkill).

Proof state (the harness lives in the workspace, scripts/offline-e2e.mjs, REUSE=1 reuses a
completed phase-A profile): chapter 40 pages / 68 MB complete with dir recorded; episode
530.7 MB complete; offline downloads page lists BOTH; reader serves pages from
hibiki-download:// with zero http loads (chapter list from cache - "chapter list served from
cache (8 chapters)" in the app's own log); watch plays the downloaded episode (readyState 4,
currentTime advancing). Gates: typecheck 0, main 515+3 skipped, web 377, build OK; the
apk-host jar rebuilt and the fix verified in its bytecode.

TEST-ENVIRONMENT FINDING, not an app bug: with CDP's
Emulation.setDeviceMetricsOverride set, the renderer dies flakily on the reader's downloaded
pages (int3 CHECK in ThreadPoolForegroundOne; 0/5 crashes without the override, every crash
with it). The harness therefore uses no device-metrics override; layout is the geometry
sweep's job. Do not re-add it to this harness.

Open: deliver a fresh Android APK from foundation HEAD (CI android-apk artifact) for the
user's on-device verification of the offline fix; the queued P0s (F2 updater consent, F3
release hygiene, F5/F6) unchanged.

## Session 2026-12-30 (part 39): the "centuries to load" report - covers were challenged, not slow; pills to the Apple scale

User report: pages/covers take ages to load; many pills oversized, some with misplaced text.
Measured first, then fixed - three real bugs and one design-system pass:

1. **MangaDex covers were BROKEN (both platforms), not slow**: uploads.mangadex.org answers
   every browser-shaped User-Agent with a JS "Browser verification" page (302 -> HTML; only
   app UAs like OkHttp's default pass). The desktop image proxy attached no headers for MANGA
   sources at all (Server.kt cast only to AnimeHttpSource - Android has always tried both),
   so its fetch carried the stub's mobile-Chrome UA -> challenged -> 200 text/html -> 18/18
   catalog covers never loaded (reproduced live: 0 loaded in 30+s). Fix, both platforms:
   an image request answered with text/html is retried ONCE with the User-Agent dropped
   (source headers kept); desktop also gained the manga-adapter header fallback.
2. **Covers were also 13x too heavy where they did load**: the full cover art (2.5MB) was
   fetched for grid cells. MangaDex's uploads CDN serves a 512px thumbnail beside every
   cover (....jpg.512.jpg, ~200KB, verified). ApkImageProxy.cover() now rewrites cover URLs
   to the variant (both twins); adapters use it for posterUrl everywhere. Live after: 18/18
   catalog covers in 2.5s, all .512.jpg; reader unchanged (1s to 5 pages).
3. **Android unit tests added** (android/app/src/test/.../ApkImageProxyTest.kt): cover()
   variant rules x4 + the challenge retry x2 through the serve() seam (local run impossible -
   no Android SDK in the sandbox; CI runs them).
4. **Pills to the Apple scale** (user: "way too big", "text in weird places"): the touch-target
   pass had forced 44px onto passive badges and chips - and non-flex badges left their text
   top-aligned. Now (DESIGN.md "Pills & chips"): passive badge = 28px centered text-xs/600;
   interactive chip (GenreChip base) = 32/36px, 12/13px text, weight 600 - and the weight
   ladder drops 500 entirely (45 font-medium -> font-semibold across 16 files).

Gates after: typecheck 0, main 515+3 skipped, web 377, build OK, geometry sweep CLEAN at
320/360/390/844x390/1280 (68 route scans, zero findings). Host jar rebuilt (mirror init
script had been wiped with the sandbox recycle - ~/.gradle/init.d restored).

NOTE for future sessions: the sandbox recycle wiped ~/.config and /tmp (JDK, profiles,
mirrors) between sessions 38 and 39 - re-download JDK 21, restore ~/.gradle/init.d/mirror.gradle.kts,
rebuild the host jar, before any E2E.

## Session 2026-12-30 (part 40): seeks measured, fixed A/B (10.5s -> 4.5s, crash -> 3.5s); the every-component type audit built and run to zero

User report: seeking a few minutes forward takes too long and sometimes crashes; "use the
multiple-sources technique from downloads for streaming too"; also asked how much of the UI is
audited per the guides. Three workstreams, all measured:

1. SEEK A/B (scripts/seek-perf.mjs, real AniLiberty episode, same machine):
   baseline (pre-prefetch dist) - seek+120s = 10,518ms; seek+300s = RENDERER DEATH (90s
   timeout; dmesg int3; app log shows net::ERR_INSUFFICIENT_RESOURCES on fragment retries then
   "playback buffering timeout after 15000ms"). After: +120s = 4,503ms, +300s = 3,503ms,
   renderer alive; second run 250ms/252ms (videoCache warm). The crash path is GONE in both
   after-runs; the resource-exhaustion retries came from sequential fetch + abort storms.
2. THE TECHNIQUE, applied where it counts: lib/fragmentPrefetch.ts - while segment N streams,
   N+1..N+3 fetch over connections of their own (fresh instances of the player's own loader
   chain: rebase > videoCache > loadActivity > proxy > XhrLoader, same HlsConfig), parked in a
   24MB FIFO cache, flushed on non-successor request (seek) or level switch; served whole on
   request. 7 unit tests (window, cache hits, re-request, seek flush, rendition switch, byte
   cap, failures, passthrough). Wired in VideoPlayer for network playback only (offline spans
   untouched); LEVEL_LOADED feeds the playlist; teardown destroys.
3. ANDROID STREAM PIPE: /_hibiki/stream went through shouldInterceptRequest - each segment
   parks one of WebView's few request threads, and the intercepted pipe is the Chromium
   40739128 class (re-sent Ranges, misaligned streams) - the documented reason FilesServer
   exists. StreamProxy now answers from the loopback server (serve() beside the interceptor
   fallback, one shared fetch with a test seam); platform/android playableUrl goes absolute
   through the loopback base when the server is up. StreamProxyTest (4 JVM tests) pins status/
   header/Range/session mapping. Needs the user's device for the final word.

DESIGN AUDIT (scripts/design-audit.mjs): computed type of every visible text element per route
+ pill paddings, checked against DESIGN.md/Apple (weight ladder, 11px floor, tracking rules,
4px pill padding). Found and fixed: 91 small-bold (<=14px) 700->600, 22 uppercase tracked
eyebrow labels -> sentence case tracking 0, 3 tracking-below--0.02em (hero/onboarding
-0.04/-0.03). DESIGN.md Typography rewritten to the applied Apple ladder (no 500; 700 only
16px up). After: mobile-360 300 elements / desktop-1280 353 elements, ZERO violations; every
size on scale {11,12,13,14,16,18,20,24,36,60}. Geometry sweep re-run clean both widths
(26 scans, 0 findings). Gates: typecheck 0, main 515+3, web 384 (7 new), build OK.

Open: the single remaining 14px/700 element (in-ladder, cosmetic); Android stream-pipe fix
needs on-device verification; one 11px/600 count grew (eyebrows now 600 - intentional).

## Session 2026-12-30 (part 41): the user's four goals - all four at ZERO, measured; the cutesy-premium type system landed

User's goal statement: no information twice, all spacing multiples of 4, card radius 24 with
inner 16, SF Pro Rounded display + SF Pro body (Structured-app feel). One legal correction:
Apple's SF license forbids bundling SF fonts in non-Apple apps, so the stacks are
platform-first - real SF Pro Rounded (ui-rounded) / SF Pro on Apple hardware, bundled OFL
stand-ins Nunito Variable (display) / Inter Variable (body) everywhere else. Nothing was
bundled before this session (Android silently fell back to Roboto); both families now ship
(fontsource-variable), CSP-clean.

THE AUDIT GREW TEETH (scripts/design-audit.mjs): now measures, per route at mobile-360 AND
desktop-1280 - weights (ladder), 11px floor, tracking rules, pill paddings (4px grid),
SPACING grid (every computed padding/margin/gap a multiple of 4), RADIUS system (containers
>=100x60 must be 24 or 16), and DUPLICATED INFORMATION (same normalized text visible 2+,
informational elements only - controls may share labels; nav landmarks excluded; hover
reveals/zero-size/off-viewport excluded). Self-provisioning (installs MangaDex) so it audits
real content. Found and fixed along the way:
- 545 half-step spacing utilities normalized (0.5->1 etc, 49 files) - spacing is now ALL 4px.
- rounded-xl re-pointed 14->24 (cards), interactive controls moved to rounded-2xl (16).
- The card hover overlay repeated the title under a poster with no description - removed.
- "Filters" headings inside the filter sheets/spotlight panel - removed (the opener button
  still says it); sidebar "Downloaded episodes" -> "Downloads"; settings "Home" -> "Home feed"
  (all 3 locales).
- THE BIG ONE: installed APK extensions listed one row PER LANGUAGE SOURCE (MangaDex: ~50
  rows, "MangaDex AF/SQ/AR/..."). Root fix: runtime.installedPackages() (package -> one source
  id) + InstalledVersions.packages; the Sources screen and the sidebar badge (lib/
  sourceUpdates.ts) now share ONE merge + ONE isInstalled (lib/marketplaceMerge.ts) - the two
  had drifted and could disagree; one card per Android package across repositories; a package
  no repository lists gets one card from its manifest (SourceInfo gained packageName).
- Marketplace test added (MangaDex fifty-ids case); marketplaceMerge is the shared seam.

FINAL MEASURED STATE: mobile-360: 265 texts/108 pills, ZERO violations. desktop-1280: 430
texts/135 pills, ZERO violations. Geometry sweep clean at both widths (26 route scans, 0
findings). Gates: typecheck 0, main 516+3, web 384, build OK.

Debugging lesson recorded: dist/ went stale mid-session (vite emptyOutDir refuses to clean an
outDir outside root with leftover chunks; the old entry chunk kept its name and the app loaded
the old code while tests passed) - rm -rf dist && npx vite build is the reliable sequence; the
'22ms build' output means nothing transformed. Also: grep hits inside the entry chunk misled
the hunt - locale tables inline there made old-code patterns match; verify the SPECIFIC
function shape, not a substring.
