# AGENT-STATE — the working memory of this fork

**Read this file FIRST, every session, before doing anything else.** The sandbox that works on
this repo gets recycled between sessions; its filesystem and any in-progress context are lost.
Everything that matters lives here and in CONTEXT.md, in git, on the `custom` branch of
`iruzen-sensei/Grimwore`. If you are an agent (or the author) starting fresh: this file is your
previous self. Update it at the end of every session that changes anything.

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
| 2027-01-01 | `79d7231`+`815ea77` | The phone pass over the content routes (mobile player's top actions named, the anime title page's floating bar is its own nav landmark); then the rebuilt-extension break: keiyoushi/yuzono rotated their builds and CI's live-resolved fixtures moved to extensions-lib 18 - host coroutines 1.11 (the 4-param runBlockingK\$default does not exist in 1.10.2) + MPVStreamable added to the bundled source API; 98/98 host tests, all six fixtures load, CI green x2, artifacts delivered |
| 2026-12-28 | `f477696`+`23dd4ca` | The campaign, pass two: coverage backlog (manga 94% / dispatch 100% / sources 95%) + the bug the new tests caught (a downloaded chapter's folder was derived twice - an upstream rename hid pages and orphaned them; the row records its folder now, migration 0025); the live content-route harness (`scripts/live-content-scan.mjs`) scanned reader/title/watch with REAL MangaDex + AniLiberty content, all clean; 9 unnamed player buttons named; sr-only h1s on reader + watch; JellySlider hardened (lostpointercapture, guarded release) |
| 2026-12-19/20 | `de9d249`..`d58a378` | Offline/large-file playback fixes (4 iterations, see CONTEXT.md); download accelerator (parallel piece fetching, `src/core/api/downloadParallel.ts`); Windows build pipeline; custom keystore signing |
| 2026-12-20 | `7c7b329` | Manga repos: Komikku index parsing, capability fix (`.animeextension.` = PLAYBACK else MANGA), preinstalled yuzono manga-repo + cursed-manga-repo; download speed readout (`speedBytesPerSecond`, `formatSpeed`) |
| 2026-12-20 | `05449d3` | keiyoushi fix: sibling index-spelling fallback (`rawIndexSiblings`), `.pb`→JSON mapping, spelling dedupe in `repositoryKey`, keiyoushi preinstalled (own seeding marker `apk-keiyoushi-repository-seeded`); AGENT-STATE.md created |
| 2026-12-21 | `f647cea` | "Sources fetch nothing" fix: keiyoushi extensions demand the default HTTP client carry no IgnoreGzip/Brotli interceptor - removed from both NetworkHelpers (Android + apk-host); okhttp-zstd added (their template's zstd DecompressionAlgorithm). JarFixer: 4 dex2jar/R8 families repaired (t1-t3 frames, <clinit> Object/Enum self-instantiation, coroutine-state allocation, inlined exception throws), CONVERTER_VERSION 3, COMPUTE_FRAMES with lenient common-superclass. Android verified end-to-end via live harness (`scripts/keiyoushi-test/drive.py`). Windows: one register-fusion case (z.o) remains - see Open items |
| 2026-12-21 | `f75265f` | FilesServer: Range cap scales with file size (size/40, clamped 3-16 MB) - far seeks into 1-2 GB downloads need ~4x fewer round trips; test updated |
| 2026-12-22 | `ffe9346`..`caea715` | Manga fetching fixed for real (dex ground truth vs baksmali, CONVERTER_VERSION 4; MangaDex 62 / MangaMillion 108 sources link, AchyManga live-verified); host READY before conversion (the Windows install timeout); one home/catalog for both kinds (`browseKind`); desktop range cap; tappable tags; deep audit committed (`docs/AUDIT-2026-12-22.md`); Apple-brief transition polish (interruptible page transitions, desktop gets them, press feedback, reduced-motion); visible build id (Settings → Data) + build-stamped installer names; host startup errors carry the host's output tail |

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

## Session 2026-12-25 (part 28): the two live bugs + UIBrik round 1 (00fa195)

USER REPORTS -> both root-caused and FIXED, tests added:
1. "manga:pages: Sqlite Error: no such column: complete" - THE JOURNAL ORDER BUG, proven by test:
   0024_chapter_complete shipped with a hand-written `when` (1769500000000) OLDER than 0023's real
   timestamp (1797774146539). Both migrators (drizzle's own on desktop, core/db/migrate.ts on
   Android) apply only entries NEWER than the last applied one, so EVERY install updated from an
   earlier build silently skipped 0024 - the complete column never existed (fresh installs were
   fine, which is why live checks here passed). FIX: core/db/heal.ts - idempotent PRAGMA-based
   heal (chapterCompleteStatements/pendingHealStatements sync for desktop's better-sqlite3,
   healSchema async for Android), run at every DB open after migrations on BOTH platforms
   (main/db/index.ts, platform/android/db.ts). Tests: core/db/heal.test.ts (3) pin the journal
   bug itself, the fresh-install path, and the end-to-end 0023-era DB -> heal -> manga:pages SELECT.
   The journal itself is NOT touched: bumping 0024's `when` would re-run it on installs that DID
   apply it (duplicate column error at boot).
2. "a lot of the anime sources show Error 403" - Cloudflare now binds clearances to the client's
   TLS/JS fingerprint, so the old retry (cf_clearance + browser UA replayed from Node's undici)
   is rejected; reproduced live (anikappa.in.ua 403s undici, 200s curl; even real Chromium on this
   datacenter IP sits at "Just a moment..."). FIX: core/extensions/netFetch.ts now retries a
   challenged request ONCE through the real browser page (getPlatform().browser.browserFetch -
   same TLS/fingerprint/cookies as the check itself); when the window cannot get through either,
   the challenge answer is kept so the screen still offers the visible check window. Settle
   ceiling 4s -> 10s on BOTH browserFetch hosts (only a challenged page waits near the ceiling;
   pooled 5 min, so a slower site pays once). netFetch default UA 131 -> 132 (the session's own
   Chromium; a clearance is UA-bound). Tests: netFetch.test.ts +3 (fallback serves, both-fail
   keeps the challenge, unavailable keeps the challenge).

UIBRIK (uibrik.com) ADOPTION - ROUND 1 SHIPPED:
- Sources: https://uibrik.com/r/<slug>.json is the full-source registry (bookmark-button,
  expand-button, inline-confirm, download-button, mute-toggle, pagination, interest-picker);
  the page HTML only shows a collapsed preview. Raw copies + metas in workspace
  scripts/uibrik-raw/ (NOT in the repo).
- Ported to this app's tokens (text/text-muted/muted, lucide for tabler, --color-border) in
  src/renderer/src/components/uibrik/: BookmarkButton (+controlled `saved`), ExpandButton,
  InlineConfirm, DownloadButton (+controlled `phase`), MuteToggle, Pagination (@container
  queries intact - the phone/desktop behaviour is the component's own), InterestPicker
  (+`footer` prop) + onboardingKit.tsx. Deps added: react-use-measure, @number-flow/react.
- WIRED: BookmarkButton = anime title save (unsaved click -> "watching"; saved click opens the
  existing category menu - desktop dropdown/mobile sheet kept). ExpandButton = the desktop
  Sidebar is now a fixed 68px icon rail with hover labels (the resizable sidebar is gone by
  design; --sidebar-width stays 68; right-click customize + badges + section memory all kept).
  DownloadButton = anime episodes header + manga chapters header (controlled phase/progress
  from the real batch; a press during a batch cancels it). InlineConfirm = downloads page rows
  (episode/chapter/title/manga - the confirm Modal is DELETED), history reading-card removes,
  downloads-panel Cancel-all, profile XP clear (desktop). i18n: common.confirm + detail.download
  x3 locales.
- NOT YET WIRED (ported and ready): MuteToggle in VideoPlayer (scripts/uibrik-integrate-2.py has
  the exact anchors), sources repository-remove InlineConfirm (same script - its s-wiring regex
  needs the real onRemove text), Pagination on the sources "Available" list (the one list with
  a true total; desktop should get windowing too), InterestPicker for the filter panels' plain
  multi-select chip rows (SearchFiltersPanel FilterControl). Skipped on purpose: catalog/search
  paging (the source APIs return no totals - infinite scroll is the honest pager), mobile volume
  (OS-owned), menu-surface deletes (direct + reversible), profile XP mobile sheet (dialog kept).
- Gates: tsc 0, main 520+6 skips, web 385, vite build clean, pushed as 00fa195. CI not yet
  watched this session; no artifacts delivered yet.

GOTCHA for next time: the anime detail route file has ONE U+0085 (NEL) at line 124 - the Read and
Edit tools reject it as binary; edit it with python (grep -a to search). The InlineConfirm wiring
replacements must NOT go through re.sub replacement strings with braces (double-escaped quotes
corrupted the JSX once - see the line-rewrite fix in the session shell history / commit 00fa195).

## Session 2026-12-25 (part 27): wallpaper + blur, jelly seek bar, harness notes

- The background picture lives in uiStore (backgroundImage data URL + backgroundImageBlur
  0..40); __root.tsx renders the blur as a first-child backdrop-filter overlay - that is the
  one safe way to blur a background without z-index games (it only blurs what is painted below
  it). Settings > Appearance > Background picture row (BackgroundImageRow).
- The player seek bar (desktop AND mobile) is JellySlider itself now. JellyThumb remains for
  the search filters' dual-thumb ranges. JellySlider: onDragStart/onDragEnd + bufferedPercent/
  trackClassName/fillClassName + key stopPropagation.
- HARNESS: scripts/cdp-eval.mjs RUNS THE EXPRESSION UP TO TWICE (probe loop + answer loop) -
  never put irreversible clicks/drags in it without guards; its `(async () => ...)` answers
  sometimes print {} when an exception leaves the loop - retry or re-shape. Synthetic
  dispatchEvent pointer events CANNOT drive pointer-capture components (setPointerCapture
  throws on a nonexistent pointer id); use scripts/cdp-drag.mjs (trusted CDP Input events,
  wakes player controls first). Before dragging over the player: controls timeout makes the
  bar pointer-events-none; cdp-drag's wake move handles it. The ImageCropper overlay
  (z-[95]) covers the app while open - an accidental pick into the BrandRow input (the FIRST
  file input on the settings page) opens it; reload to clear.
- MissAV's 4-hour test stream dies (readyState 0) on a far seek from this sandbox - seek
  mechanics verified via the pill + currentTime jump; not a player bug.



- RECYCLE WIPED EVERYTHING AGAIN: re-clone custom, npm install, electron-rebuild
  better-sqlite3 (or every DB IPC fails with "module better_sqlite3.node"), JDK21 (Adoptium),
  host via `JAVA_HOME=/tmp/jdk21 ./apk-host/gradlew -p apk-host :installDist`, AND for the
  Android app: `npm run android:build` (cap sync generates cordova.variables.gradle) + an SDK
  at /tmp/sdk (cmdline-tools; platforms;android-36 build-tools;36.0.0; pass ANDROID_HOME=/tmp/sdk
  to gradlew). Disk filled once: /tmp/my-project (a stale 4.2G copy) + download/'s old builds;
  cleaned both.
- The reader's "chapter could not be loaded" now prints the underlying error (read route,
  loadFailed block). When manga "doesn't fetch", check in this order: fresh install works
  here (verified AchyManga 1.6.2 twice) -> the user's network/region/antivirus; the surfaced
  message names it.
- Liquid glass lives in globals.css (.liquid-glass / -strong) - the study's WebGL refraction
  cannot apply to DOM; we took its CSS mode recipe + a dispersion fringe.
- Android icon variants: HibikiIconPlugin + aliases in the manifest; the LAUNCHER filter is
  on the ALIASES now, not MainActivity (updates may drop the home pin once). apply-brand
  writes ic_launcher_tile*/ic_launcher_mono* sets + their background colors + anydpi XMLs;
  sources: brand/icon.png (logo), the tile is generated in apply-brand, brand/icon-mono.png.
- window.hibiki.appearance exists ONLY in the android bootstrap (settings row gates on it).



- Android icon replacement MUST delete the old webp twins before writing PNGs (duplicate
  resource name = broken gradle build); the adaptive background points at @color, not the
  stock @drawable vector.
- The packaged app's userData stayed hibiki-desktop (verified again) even branded; the
  executable inside linux-unpacked is still hibiki-desktop too. Only installer/labels brand.
- JellySlider: the seek bar keeps the player's own pointer logic (JellyThumb = visuals only);
  synthetic PointerEvents cannot drive JellySlider (setPointerCapture needs a real pointerId)
  - drive it with cdp-input, and expect ONE eval per app launch when video plays under
  --disable-gpu (software decode saturates the renderer, CDP stops answering).
- The page bridge's long-poll must NOT hold the idle-stop: retain() belongs to open page
  WINDOWS. The stream closing on host stop is fine - the bridge reconnects onStarted.
- The idle-stop's guards are unit-tested via a FakeHost with retained counters.

: six user reports (see REFINEMENT-PROGRESS for the what)

- brand.json + scripts/apply-brand.mjs: build-time identity. CI runs it before both builds.
  CRITICAL live-verified detail: the PACKAGED app's userData stays `hibiki-desktop` on Linux
  (Electron uses the executable/package name, NOT electron-builder's productName) - the RAM
  harness (scripts/ram-optimization/run_session.cjs) hardcodes that; the executable inside
  linux-unpacked also stays `hibiki-desktop`. Only installer/Start-menu/APK labels brand.
- The reader exit-cleanup bug (pages.length snapshot at mount) is the kind only a live take
  catches - "page 5 of 1" in the new history card exposed it.
- RAM numbers worth keeping: JVM idle 552 -> capped 154 (install+serve verified under -Xmx192m
  SerialGC); packaged boot/idle 372 PSS; 200-page chapter open 434 / scrolled 447; renderer
  ~6 pages in memory via the window loader (200 pages proved it scales with length NOT).
- run_session.cjs needs DISPLAY in its env or the app dies before migrating the db (the seed
  then fails with "table missing" - sqlite3.connect even CREATES an empty db while polling,
  which misleads). SEED_PAGES=200 sizes the chapter.
- Hash-route navigation desyncs TanStack router after several writes; navigate through the app's
  own links (sidebar etc.) or relaunch. cdp-eval executes on every page target - side-effectful
  calls can run twice.
- Disk: the packaged build + a 200-page seed + old artifacts fill the 10G sandbox; download/
  had 4.1GB of old exes/apks (all on GitHub anyway) - cleared. Keep ~2G free before packaging.

: user reports + the take (1e0271d)

USER REPORTS -> all addressed:
1. "Downloads the update from the original devs repo without my consent" - TRUE: checkForUpdate
   hit api.github.com/repos/akkirrai1337/hibiki at EVERY LAUNCH (UpdateButton's useQuery, ungated),
   and autoUpdate=on meant downloadAndInstall "without being asked" (the UpdateButton comment
   said so) - a ~150MB upstream installer replacing the CUSTOM build. FIX: uiStore autoUpdate ->
   checkUpdates (default false) gates BOTH check sites (desktop useQuery + mobile useAppUpdate,
   queryKey ["appUpdate"]); the auto-install effect is DELETED (download only from the button);
   settings row + en/ru/uk locales ("Check for updates"). Live: no GitHub call at launch, manual
   check works. If updates are ever wanted, the channel is still akkirrai1337/hibiki (RELEASES_URL
   in shared/appUpdateSelection.ts).
2. "Windows laggy, doesn't open after install" - main's whenReady is local-only before the window
   (installBrowserUserAgent -> installPlatform -> await runtime.reload() -> handlers -> createWindow
   at ~line 583); NO network before first paint. Causes: the updater's launch-time download (gone
   with fix 1) + Windows Defender scanning the unsigned 158MB exe each launch (inherent to
   unsigned builds; the only real fix is code signing). Single-instance lock restores+focuses the
   existing window on second clicks - correct for a healthy instance.

THE TAKE (kill -> auto-resume -> 100%) - DONE, and it caught 3 REAL BUGS (all fixed + tested):
- Killed ep2 "Fool Night" at 55%, relaunched: "recovered at 55% after the app stopped" ->
  "done in 78s, 647.1 MB", ffprobe 1920x1080 h264+aac, full span map.
- BUG 1: a network AbortError mid-piece => runDownload read "paused" (abort + !cancelled);
  auto-retry never fired. Fix: downloadParallel worker re-labels aborts while signal is live as
  "network connection aborted mid-piece"; the no-failure stall guard throws a transient error
  instead of abortError.
- BUG 2: a piece the server stopped serving hung forever (no deadline). Fix: ParallelPiece.timeoutMs
  (segments 120s; chunks clamp(bytes/200KBps, 120s, 600s)); on expiry the half-written spool is
  removed (Linux unlinked-inode makes that safe - the zombie stream keeps writing to nowhere).
- BUG 3 (THE BIG ONE): parallel stitcher cursor started at 0, but a resumed run's pieces start at
  track.nextIndex => resumed multi-connection downloads NEVER STITCHED (spools filled, percent
  frozen, misreported as pause). Single-connection resumes (part 19's verification) masked it.
  Fix: cursor = pieces[0].index; completion = first + pieces.length.
- BONUS BUG 4: double start() raced the async resolve (two concurrent runs; the second's fresh
  cleanup deleted the first's spools - ENOENT on piece 0). Fix: `starting` claim set.
- 3 new downloadParallel tests (foreign abort, deadline+spool removal, resume cursor): file now 9.

PLAYER BITS live-verified: speed slider+preset (1.5x/0.5x on video.playbackRate), quality cap
(dataSaver on + 480 caps -> real stream capped at 480p; auto -> 1080p), jump-back pill renders
("Back to 5:01"). TWO bugs found+fixed: the pill existed ONLY in the mobile bar (desktop bar
markup added, same Undo2 button), and {time} never interpolated - i18n needs {{time}} (the same
trap the manga sheet hit in part 20; check single-brace strings in locales!). The pill's CLICK
path is code-verified only (the 5s window beat the scripted click on this slow sandbox).

MANGA QUEUE INDICATOR: shipped (title chip via one-shot activeChapterDownloads + progress-event
invalidation, clock on queued rows, Cancel in the sheet, 3 locales). LIVE checks BLOCKED: every
manga APK repo (yuzono x2, keiyoushi) 503s this IP on raw.githubusercontent (the anime repo
recovered; per-URL throttling), and the APK host installs https-only. Same block covers the
200-page reader stress test. Retry when raw recovers.

ENVIRONMENT NOTES: recycle wiped the repo again (clone + npm ci + JDK re-fetch); vite builds MAIN
too (dist-electron/main) - tsc alone leaves it stale. cdp-eval executes its expression on EVERY
page target until one answers - guard side-effectful calls (a downloads.start ran TWICE once -
the double-start guard now holds). Real input needs Input.dispatchMouseEvent (cdp-input.mjs;
synthetic events don't reach React pointer handlers); the player controls auto-hide while playing
(~2s) - wake with a mouseMoved then act fast, or pause first. location.reload() on the file://
app can fail route chunks and crash the renderer - never reload; relaunch electron instead.
The Settings UI is ENGLISH by default (player shows RUSSIAN source names); the Data saver row is
in Settings > Network (not Player).

Gates: tsc, main 513 + 3 JVM skips, web 377; CI green x2 (1e0271d); builds delivered.

## Session 2026-12-24 (part 22): security/privacy sweep (ed9b7dd)

ENVIRONMENT: the sandbox recycle WIPED the repo dir itself this time (only my-project/download,
scripts, skills, upload survived). Recovery: clone custom branch (gh-token in scripts/.gh-token),
npm ci + electron-rebuild better-sqlite3 (background, ~15 min), JDK21 from Adoptium (background).
NOTE: ~/.config/hibiki-desktop SURVIVED (db + repositories) but had no extensions installed - a
"no-sources" live check means INSTALL ONE first (hibiki.sources.marketplace([repo-url]) ->
hibiki.sources.install(ext, url) -> hibiki.sources.latest(id, 3)).

CRITICAL BUILD FACT (cost an hour): vite builds the MAIN process too (vite.config.ts outDir
dist-electron/main) - `tsc -b` alone only refreshes dist-electron/src/**. After ANY main-process
edit: `npx vite build` (24s) or the running app is stale. Symptom: live check contradicts the
source. dist-electron is NOT in git; the clone ships none of it.

UA (the privacy item): platform/electron/userAgent.ts installs a stripped session UA at startup
(first line of whenReady). Electron splices `hibiki/x.y.z Electron/a.b.c` BEFORE the Safari token
(first version cut after Safari -> did nothing; caught live). Strip = drop whitespace tokens
matching ^(Electron|<app.getName()>)/\S+ (app name escaped). http.ts uses getBrowserUserAgent()
?? FALLBACK (Chrome/132); updates.ts GITHUB_USER_AGENT = Chrome/132 (the ONE manual string; on
the standing checklist now). Live-verified: navigator.userAgent clean, marketplace->install->
catalog works (ani-liberty, "Fool Night").

IPC AUDIT (all ~90 handlers): FIXED (1) setWindowOpenHandler passed any scheme to
shell.openExternal -> now /^https?:/i only. FIXED (2) extension ids -> path joins in
runtime.install/installResolver/uninstall -> ExtensionRuntime.assertSafeId
(/^[A-Za-z0-9][A-Za-z0-9._-]*$/). Verified clean: sanitizeFilename (downloads), safe() (manga),
banner mime allowlist + fixed name, thumbnails DB-only, updatesOpenRelease github prefix check,
logExport fixed paths. Accepted-by-design (documented): playerResolveStreamUrl + apk-image scheme
are renderer-reachable fetches; the renderer can already ask sources to fetch anything.

PROTOCOLS re-read: hibiki-download:// = realpath containment (strict startsWith(dir+sep) AFTER
realpath both sides; symlinks out -> 403). hibiki-profile:// = charset + extension allowlist.
hibiki-apk-image:// = proxy to jailed APK host only. No traversal/SSRF.

EXTENSION SANDBOX verified: vm.createContext in pooled worker_threads (extensionHost.ts pool:
WARM 2 / MAX_IDLE 4 / TTL 2min), bridge globals only (globals.ts buildExtensionGlobals - no
require/process/Buffer in scope). Honest limit documented in tracker: vm + host-realm closures is
not a hard wall; the worker (no main-process powers) + origin guard + trust model is the real
containment.

REFERER: playerHeaders.ts injects exactly the source-registered playback headers, origin-scoped,
redirects carried explicitly (onBeforeRedirect followRedirect). Nothing beyond the source's needs.

Gates: tsc, main 507 + 6 JVM skips, web 377; CI green x2 (ed9b7dd); builds delivered.

REMAINING (the honest list): continuous kill->resume->100% live take; part-17 player bits with a
real stream (speed slider, jump-back pill, quality limits); 200-page reader stress + offline path
after 0024; manga chapter queue indicator on the title screen. That is all that is left open.

## Session 2026-12-24 (part 21): brand row + AI presets + auto-retry (eae040d)

THE REPORTED BUG: "changing the app's logo is not working... and the name too" - TitleBar.tsx and
Onboarding.tsx read brandingStore via getState() (a SNAPSHOT; no re-render on change). Fixed to
subscriptions (brandLogo/brandName via the zustand hook). The logo picker was also a plain file
take; it is the profile picture's flow now (ImageCropper, 256px WebP, GIF passthrough) - the
ImageCropper is fully generic (src, size, onCancel, onDone(dataUrl)). Live-verified in electron:
typed name -> document.title moves per keystroke; DataTransfer-dispatched file -> cropper opens
-> Save -> title bar img becomes the framed WebP instantly (no reload). NOTE for future live
tests: agent-browser upload only takes input refs (the label wraps a hidden input - dispatch the
file via DataTransfer instead); the AI settings section is its own category reached by clicking
the "AI" button in Settings' category list.

AI PRESETS (settings.tsx AiSection): chips Gemini (generativelanguage.googleapis.com/v1beta/openai
+ gemini-2.0-flash; free-tier key from Google AI Studio), Z.ai GLM (api.z.ai/api/paas/v4 +
glm-5.3-flash per docs.z.ai quick-start), Local (Ollama 127.0.0.1:11434/v1). One tap fills
baseUrl/model; key always the user's own - NO KEY SHIPS IN THE APP (told the user plainly: keys
cannot be gotten for free on someone's behalf; free TIERS exist and the hint points at them).
i18n presets/presetsHint/presetGemini/presetGlm/presetLocal x3 locales.

AUTO-RETRY: runDownload catch -> isTransientDownloadError (/HTTP 429|HTTP 5\d\d/ or
/ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|fetch failed|network/i) -> autoRetry.delaysMs
(exported MUTABLE for tests) 15/30/60s; state.retryCount/errorPercent reset when percent passes
the failure; guard on the timer: cancelled/running/!errored/absent-from-map -> stand down; manual
retry wins the race. Status stays "error" with "(retrying in Ns)" appended. Harness: remote value
"!HTTP 429" = thrown error (per-request failures in tests); settled() takes 1-2 args (statuses)
- NOT three.

Gates: tsc -b (emit AND --noEmit both), downloads 18/18, main 507 + 6 skips, web 377; CI green x2
(eae040d); builds delivered. Sandbox note: download/ was cleaned of the 12 superseded build pairs
(3.4GB) to fit the 10G disk - keep only the newest pair plus the named keepers.

## Session 2026-12-24 (part 20): Android proxy; resume hardened by live pass (f6b3829)

Sandbox RECYCLED HARD before this session: hibiki/ was EMPTY (only download/ + scripts/ survived
outside). Recovery: clone custom branch from GitHub (b8f9629), npm ci (then `npm rebuild
better-sqlite3 --runtime=electron --target=$(node -p "require('electron/package.json').version")
--dist-url=https://electronjs.org/headers` - the ABI mismatch crashes everything db-backed
otherwise), JDK21 from api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse
-> /tmp/jdk21, host via `JAVA_HOME=/tmp/jdk21 ./apk-host/gradlew -p apk-host :installDist`
(NOT ./gradlew from root - the wrapper is at apk-host/gradlew and android/gradlew).

ANDRIOD PROXY: android/.../ProxyConfig.java (parser + volatile Proxy list + ProxySelector +
WebView via androidx.webkit ProxyController: addProxyRule + bypass 127.0.0.1/localhost/::1,
guarded try-catch so a stub webkit never breaks the OkHttp side - also what makes JUnit pass);
wired: Http.java .proxySelector, android NetworkHelper.kt clientBuilder, HibikiNetPlugin.setProxy,
native.ts + bootstrap.ts network.configure (try/catch warn), settings ProxyRow on both platforms
(proxyHintAndroid i18n x3), isMobile from @/lib/mobile. NOTE: androidx.webkit.ProxyConfig vs
app.hibiki.ProxyConfig name collision - use the qualified name inside ours. Host: Main.kt --proxy
-> HostProxy.kt (object; apply resets to NO_PROXY on null/malformed) -> host NetworkHelper
.proxySelector; electron apkHost.ts spawn appends --proxy from getNetworkConfig(). Tests:
ProxyConfigTest (4) + HostProxyTest (4; KOTLIN: proxy.type()/address() are METHOD calls - no
synthetic properties). MY HostProxyTest LEAKED a socks proxy into the shared selector and broke
MediaProbeTest in the full-suite run (test isolation: apply resets at the end now).

LIVE RESUME PASS (the part-19 feature) - the live test found 3 REAL bugs, all fixed in
downloads.ts:
1. Signed/expiring segment URLs: downloadHls now re-resolves each RESUMED track's playlist
   (prepareHlsTrack on the link, swap playlistUrl+segmentUris when the count matches; live-edge
   shift -> keep saved URLs). Test: fresh -new suffix URLs fetched, -old never requested.
2. Journal snapshots were LIVE OBJECTS captured by reference (hlsTracks mutated after the
   snapshot was queued -> journals describing states that never existed, spans > nextIndex,
   sum > file). Fix: JSON.stringify at enqueue (frozen), writeText temp + rename (atomic),
   appendPiece AWAITS state.journalWrite. spoolFilesOf also cleans .download.json.tmp.
3. nextIndex was set in onPiece AFTER appendPiece -> snapshots mid-piece had one span past
   nextIndex -> that segment re-fetched AND APPENDED TWICE on resume (stutter). Fix: set inside
   appendPiece before the checkpoint. Plus files.truncate (new optional port method, electron
   implements): loader cuts a file past its last span back to the boundary (at most one segment
   re-fetched) instead of discarding; stat < spans still discards. Test harness got truncate
   (slice) + list-really-lists + append-callback-honoring fetchToFile + restart() helper.

LIVE-TEST MECHANICS (for next time): agent-browser --cdp tab handling breaks once the app opens
player windows - use scripts/cdp-eval.mjs (direct CDP websocket over ws from node_modules; runs
the expression on the first target that answers). Onboarding skip: localStorage
hibiki-ui {state:{onboardingCompleted:true},version:0} + reload. Sources: hibiki.sources.
repositories.list() -> marketplace(urls) -> install(ext, url) (AniLiberty + AnimePahe answered;
AnimeOnsen 403). IMPORTANT: the MAIN process runs dist-electron (tsc -b) - `vite build` alone
rebuilds only the renderer, and the main code stays STALE (this burned two live cycles).
Downloads land in ~/.config/hibiki-desktop/downloads/<title>/. LIVE RESULTS: SIGKILL at 9% ->
relaunch AUTO-RESUMED and continued (16%+); rate-limited CDN: 429 at segment 532/1778, every
retry resumed at 532 (never zero); full completion (Oden special) left .ts + 4 .vtt + no journal
+ list row. NOT live-seen in one take: kill->resume->100% continuous (rate limit intervened).
Disk: the sandbox FILLED (9.9G) - the test downloads were ~2.7GB; delete test titles from
~/.config/hibiki-desktop/downloads when a session does heavy download testing.

Gates: tsc, main 508 + 3 JVM skips, web 377, host 98/98 (test task via
`JAVA_HOME=/tmp/jdk21 ./apk-host/gradlew -p apk-host test`). Android ProxyConfigTest runs in CI
(:app:testReleaseUnitTest) - locally requires the SDK (not restored; ProxyConfig.java was
stub-compiled with hand-written android.os/androidx.webkit stubs instead). CI green x2 on
f6b3829; builds delivered. NEXT: auto-retry with backoff for rate-limited downloads; the
continuous kill->resume->100% take; browserFetchHost session UA; IPC audit; protocol re-read.

## Session 2026-12-24 (part 19): downloads resume from where they were cut; the metadata off-switch

User ask: downloads cut midway must continue (not restart) when connectivity returns or on retry,
plus continue the refinement effort. Sandbox survived from part 18 (repo at 9d84197, deps OK,
/tmp/jdk21 GONE - 6 JVM skips, CI runs them).

RESUME (core/api/downloads.ts + downloads.test.ts): (1) an errored download keeps its entry
(state.errored) - the renderer's retry (activeDownloadsStore.retry -> hibiki.downloads.start) now
meets a start() that queues a resume when an entry exists, so only missing segments/bytes are
fetched; active() filters errored entries (the error chip owns those); the error event now carries
percent. (2) an on-disk journal `<outFile>.download.json` (writeJournal/removeJournal, throttled
1.5s checkpoints + forced on first write/HLS re-resolution/pause/error; serialized behind
state.journalWrite so a removal can't be undone by a slower earlier write; spoolFilesOf cleans it
on cancel/remove): loadJournals at createDownloadsApi scans paths.downloads subdirs, validates
against disk (HLS: stat == spans sum exactly, init present; MP4: file size IS the resume point),
rebuilds entries; journal status "downloading" (killed mid-flight) auto-queues resume at startup,
"paused" waits; unbacked journals take their files with them. downloadHls drops the guessed-name
journal when outFile is re-resolved. Manga needed nothing (pages are files; retries skip existing).

OFF-SWITCH: NetworkConfig.disableThirdPartyMetadata (default false) through networkSync ->
hibiki.network.configure; gates at the top of skipTimesFor (returns no segments, keeps malId) and
titleLogoFor (returns null); Settings > Network toggle "Only the sources' servers" (EyeOff icon),
i18n x3. With it on: nothing but source servers is contacted - the audit table's third-party rows
all become switchable-off.

TEST HARNESS NOTES (downloads.test.ts): list() now really lists the in-memory map (loadJournals
needs it); fetchToFile honours a callback `append` the way the real port does; setup returns
`restart: () => createDownloadsApi(runtime)` = the app reopening over the same files. 5 new tests:
error-then-retry fetches only seg3; crafted killed journal (status downloading, 2/3 segments,
spans on disk) auto-resumes and fetches only the missing segment (not even the playlist);
paused journal stays paused (active() 1 item paused 67%) until resume(); a partial-tail journal
(8 bytes vs spans 4+4? no - 6 bytes vs 8) is cleaned with its files; MP4 journal resumes with
Range: bytes=5- (craft files BEFORE restart(), destructure restart not api).

Gates: tsc, 377 web, main 503 passed + 6 JVM skips (5 new). Live: app boots with loadJournals in
the startup path (no crash, branding persisted). NOT live-verified with a real source: kill-mid-
download/relaunch needs the JDK + gradle host (recycled) - REFINEMENT-PROGRESS.md's first
robustness item for the next session. Off-switch not live-clicked either (row renders per tsc +
pattern of its siblings).

## Session 2026-12-24 (part 18): branding from Settings, first hardening pass, REFINEMENT-PROGRESS.md (a2cb2ec)

User asks: custom logo + app name from Settings (gallery image); a whole-app refine/harden/
de-track effort across sessions with a progress file in GitHub; sources must not track. Sandbox
recycled before the turn (repo re-cloned at 423372e, npm ci + electron-rebuild in background,
/tmp/jdk21 GONE -> 6 JVM skips in main suite, CI runs them).

BRANDING: stores/brandingStore.ts (persisted, zustand) + components/BrandRow.tsx. Settings >
Appearance: name input (<=24 chars), logo picker (input type=file, readLogoAsDataUrl downscales
to 256px via canvas, stored as data URL), Reset. Applies: TitleBar img, Onboarding icon +
heading (brandName || 'hibiki'), document.title effect in __root. HONEST LIMIT (hint text too):
Android launcher icon/label are the package's, no app may rewrite them at runtime. Live: typed
'Nexus' -> window title instant; injected logo -> title bar img src = data URL; both survive
reload (localStorage hibiki-branding). store gotcha: setBrand receives {name, logo} which are NOT
state keys - map to brandName/brandLogo in the setter or it silently no-ops.

HARDENING (first pass of the audit in REFINEMENT-PROGRESS.md): platform/electron/http.ts now
defaults UA to a common browser string when the caller set none (undici's 'node' was announcing
the stack to Stremio/AniSkip/UA-less sources); core/updates.ts GITHUB_USER_AGENT replaced
'hibiki/<version>' (GitHub requires A UA, a plain one suffices). Audit table written into
REFINEMENT-PROGRESS.md: no telemetry ever, per-source cookie isolation, DoH + desktop proxy
exist, the honest IP truth (a source you stream from sees your IP; proxy/VPN is the only fix;
Android proxy is the #1 next item). Next items ordered: Android proxy, optional-metadata
off-switch, UA freshness on upgrades, browserFetchHost session UA, IPC input audit, protocol
handler re-read, live-verify part-17 player bits.

Gates: tsc, 377 web, 498 main (6 skips). CI green x2. Delivered hibiki-3.4.0-a2cb2ec.apk/.exe.
REFINEMENT-PROGRESS.md is now the standing entry point for every future session; AGENT-STATE
keeps its own log.

## Session 2026-12-24 (part 17): reader rotation, visible manga downloads, player upgrades (f14ddf0)

User report: the reader flips the phone to landscape and won't re-orient; no visible way to
download mangas (wants the video side's multi-connection trick); "would these changes benefit the
app" + a pasted release-notes list (mpv, next-episode ready, jump-back, lighter quality, per-
network limits, exact resume, gone-file fallback, mobile player layout, speed slider, dead server
15s, instant downloaded start). Sandbox recycled AGAIN (repo wiped, better-sqlite3 ABI, /tmp/jdk21
gone; keiyoushi's 1770-extension list froze the tab once - driven via console IPC instead).

ORIENTATION: __root.tsx treated /read/ like /watch/ -> setOrientation('landscape') on entry =
SENSOR_LANDSCAPE, stuck until leaving. Reader now keeps the user's own rotation ('auto'); bars +
keep-awake unchanged. Desktop N/A (device undefined).

MANGA DOWNLOADS: the entire pipeline already existed (fetchPiecesInParallel = the multi-connection
trick, queue MAX_CONCURRENT_CHAPTER_JOBS=2, pause/resume, offline serving) - only the door was
missing. Chapters header gains a Download button + BottomSheet (unread / next 10 / all; skips
downloaded), i18n x3. Found driving it live (AchyManga installed from keiyoushi via console
hibiki.sources.marketplace + install):
1. Sheet labels shipped {count} - i18n needs {{count}}.
2. Desktop chapter downloads died 'fetch failed': page URLs are the host's proxied
   hibiki-apk-image://img?s=&u= form; Node fetch can't load it. downloadTransfer.fetchThrough
   routes APK_IMAGE_SCHEME through apkHost.fetchRaw (same as the renderer's <img>).
3. AchyManga 429s a whole-title burst: fetchPageWithBackoff retries 429/502-504 at 3s/9s.
4. A rate-limited chapter wore the 'Downloaded' badge: rows are written per page. New complete
   column (0024 + journal entry - THE JOURNAL GATES MIGRATIONS; tests read migrations from the dir
   but run only journaled ones, forgetting it = 'no such column' in two tests), per-page rows
   false, final write true; renderer badge/batch/menu treat partial as to-download; resume skips
   pages on disk. Old rows backfilled complete=1.
Live: 5-chapter batch -> 3 whole (12MB/51p, 9.9MB/36p, 7.5MB/33p), 4&5 partial under 429
(14p/6p) -> now resumable; sheet options interpolate (5)/(5)/(5).

PLAYER LIST: implemented speed slider 0.25-4x + preset chips (SpeedPage, playbackSpeed widened to
number, clamped to hundredths); jump-back pill after a scrub landing >=30s from scrub start (5s
window, watch.jumpBack x3); gone downloaded file plays online (getDownloadedEpisode null when the
video file's stat is missing; remove() always clears the row); per-network quality limits
(playerPrefs wifiQualityCap null / mobileQualityCap 720, Settings > Network QualityLimitRow,
autoQualityCap clamps tiers); next-episode warmup (onProgress prefetches the playerList listOnly
for the next episode 120s before end, once per episode). ALREADY EXIST (verified, left alone):
dead-server/slow-vs-dead policy (streamPolicy.ts), DASH (dash.js), resume, downloaded fast start
(FilesServer + spans), mobile player layout, adaptive quality (connectionQuality tiers + data
saver). NOT TAKEN (said so): mpv - a native per-platform player surface for what hls.js+dash.js
already play.

Gates: tsc, 377 web, 501 main (3 e2e skips = CI's JDK). CI green both workflows. Delivered
hibiki-3.4.0-f14ddf0.apk/.exe. NOT live-verified: speed page UI, jump-back pill, quality settings
render (compile+unit level only; the player needs a stream driven - do this next session if the
user reports anything).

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

## Session 2026-12-26 (part 29): the four regressions (7eb530a)

USER REPORTS on 00fa195: reader chrome cut by the screen edge, weird page loading, NO downloads
(manga nor anime), liquid glass "just blur", sliders broken everywhere. All taken:

1. PROVEN BUG (sliders everywhere): JellySlider's goo layer was -inset-x-10, so the thumb's
   `left:%` mapped to a layer 80px wider than the track - it met the fill ONLY at mid-track,
   worst at the ends. Fixed to inset-x-0 (the filter region already gives blur its room). Also:
   every instance ran a 60fps rAF loop forever; now it runs only while a spring travels.
2. Reader chrome ignored the safe-area insets (the player honors them) - notch/status bar cut
   the top bar on Android. All three chrome surfaces + the persistent back chevron now pad by
   max(rem, var(--safe-*)). "Weird loading": one aspect ratio from the first decoded page was
   applied to the whole strip; now each page's own ratio is remembered once decoded.
3. Downloads: full audit - triggers faithful (identical setDownloadEpisode/setDownloadSheetOpen
   as before), engine untouched, heal sound. One REAL crash risk found: android/db.ts heal could
   throw inside migrate() and take every DB-backed call down - now try/caught + logged. The 403
   sources still need the person-passed check window (see part 28); ask the user WHICH source
   if it persists.
4. Liquid glass (HM-dev3/liquid-glass): its real technique is WebGL (cannot wrap DOM; its own
   DOM export is backdrop-filter too). Added the DOM half it was missing: real REFRACTION via
   SVG feTurbulence+feDisplacementMap inside `backdrop-filter: url(#hibiki-glass-distortion)`
   (Chromium-only app - Electron + WebView - so it applies). GlassDefs mounted in __root; the
   plain-blur declaration stays as fallback ahead of the url() line.
5. WIRED: MuteToggle in the player's mobile bar (wrapper span keeps stopPropagation), sources
   repository-remove InlineConfirm (the Modal + pending state deleted). STILL NOT WIRED:
   Pagination (sources list), InterestPicker (filters).
6. NEW REVIEW TOOLS (the user asked for a GitHub-verified component reviewer): stylelint
   (config-standard, .stylelintrc.json, `npm run lint:css` - GREEN) + scripts/design-lint.mjs
   (`npm run lint:design`): every spacing/size utility must sit on Tailwind's scale. IT CAUGHT
   REAL BUGS: h-4.5/w-4.5 classes (not real Tailwind - icons silently unsized) in 5 files, fixed
   to h-[18px]/w-[18px].
Gates: tsc 0, main 520 + 6 JVM skips, web 385, vite build, design-lint clean. CI green x2 on
7eb530a; both artifacts delivered. LESSON: a percent-positioned child of an over-hanging
filter layer is wrong everywhere but mid-scale - test the extremes.

## Session 2026-12-26 (part 30): the last wires, the untinted wallpaper, and live proof of fetch+downloads (0ebb740)

1. Wallpaper: the scrim (rgba(10,10,14,.32) dark / (245,245,248,.38) light) over the user's own
   picture is GONE - the picture shows as picked; readability is the blur control's job
   (Settings > Appearance, 0-40px). __root.tsx rootBackground block.
2. WIRED the last two UIBrik pieces: sources.tsx Available list = Pagination (24/page,
   AVAILABLE_PAGE_SIZE; useProgressiveList + sentinel DELETED; page turn scrolls to list top;
   reset to page 1 when the list changes). SearchFiltersPanel LongList: def.type "multi" (>=20
   options = genres) renders the InterestPicker (tray+picks, search keeps picks in the tray,
   footer=null - the drawer's live-apply owns it); tristate long lists keep their chips
   (include/exclude is two states a tray cannot say). InterestPicker got pickedText/ofText props
   for locale (search.filters.picked/of, common.pagination in en/ru/uk via
   scripts/locale-keys.py).
3. LIVE PROOF (the user's ask): manga - scripts/keiyoushi-test/drive.py against the real host:
   AchyManga v1.6.2 installs but its SITE blocks this datacenter IP (search 0); switched to
   MangaDex v1.6.8: install -> 2 sources -> popular search -> getById -> chapters -> 20 pages,
   ALL STEPS OK. drive.py's hardcoded APK URL now points at the MangaDex release (old tags 404 -
   keiyoushi rotates them; get fresh ones from the GitHub API releases list).
   anime - app-level over CDP (scripts/live-anime-steps.mjs, strings-only results: objects
   vanish over this CDP link, do not trust them): repositories.list 5 -> marketplace 25
   extensions (result field is .extensions, NOT .index/.entries!) -> install AniLiberty ->
   search "Fool Night" 5 titles -> 1 group 7 episodes -> downloads.start -> 0%..3% climbing.
   scripts/live-workflow-check.mjs (same but with onboarding wait) kept as the reusable driver.
4. CRITICAL local-only gotcha that burned an hour: after a sandbox recycle `npm install` builds
   better-sqlite3 against SYSTEM node (MODULE_VERSION 137) while Electron 34.5.8 needs 132 -
   every DB IPC then fails with "compiled against a different Node.js version" and the app sits
   on onboarding with zero sources. Fix: npm rebuild better-sqlite3 --runtime=electron
   --target=34.5.8 --dist-url=https://electronjs.org/headers (FULL version, "34.1" makes gyp
   die with "Invalid version number"). CI is unaffected (electron-builder compiles its own).
5. Gates: tsc 0, main 520+6, web 385, design-lint + stylelint green. CI green x2; both artifacts
   delivered, "interest-picker" verified present in the shipped APK bundle.
   NOT DONE: none of the UIBrik set remains unwired. The wallpaper screenshot check was
   code-verified only (backgroundColor removed); no visual pass was taken of the scrim removal.

## Session 2026-12-27 (part 31): the axe audit answered (9166494)

CRITICAL session-start fact: the recycle WIPED hibiki/.git and ALL of hibiki's working tree -
only the workspace repo (outer, "Initial commit") survived. Everything was on GitHub: custom
@0ebb740 (ours), ui-audit-fixes @e8d243c (a parallel audit session's fixes, a DIRECT child of
0ebb740), main @7cbf6af (the pristine import). Re-cloned; worked on a branch off ui-audit-fixes;
pushed 9166494 to BOTH ui-audit-fixes and custom (custom = the full consolidated line now).
The user's Grimwore-UI-ISSUES.md (upload/) drove this session - every item triaged against code
first (all claims true except two, see below).

Fixed (scripts/audit-fixes.py + -2.py + -3.py, all anchored replaces; locale-keys-audit.py):
1. A11y: screenshot-strip + watch back + settings swatch buttons named (aria-label from
   existing strings/tooltip; new key detail.viewScreenshot en/ru/uk). BottomSheet adds
   inert={!open} beside aria-hidden (React 19 native boolean inert) - closed prewarmed sheets
   hold no focus.
2. Document lang: i18n init + languageChanged listener sets document.documentElement.lang
   (index.html still ships lang="ru" as the pre-paint fallback). Live-verified: boots to lang=en.
3. Nested interactive GONE, twice: manga chapter card + anime EpisodeChip both rebuilt as
   plain containers with the Link as an absolute inset-0 overlay; content spans
   pointer-events-none; the pause button pointer-events-auto above (plus aria-label); the
   phone's wrapper <button class="w-full text-left"> deleted (the overlay Link opens the sheet
   via onClick preventDefault on mobile). Desktop context-menu trigger now wraps the div.
   Progress bars/hearts/play-hovers got pointer-events-none so clicks reach the overlay.
4. Contrast: profile small muted text /60,/70 -> /80 (day numbers, date range, sub, dates,
   locked achievements); RatingButton /40,/50 -> /60; TitleBar disabled /50 -> /60; Pagination
   placeholder /60 -> /80; settings placeholder /60 -> /80.
5. Small text: EVERY text-[9px]/text-[10px] raised - now zero below 11px (badges to 11px with
   pills bumped 15px->18px etc; design-lint still green).
6. Headings/landmarks: sr-only h1 on catalog, library, phone downloads/history (desktop had
   one), phone search results, desktop sources (mobile:hidden so phone keeps its one from
   MobilePageHeader), desktop settings; settings sections nav aria-labeled; the phone anime
   continue bar is now a named motion.section region (motion.section - NOT a JSX comment
   inside createPortal's args, that broke the build once).
7. Reader: fit-width WAS DEAD - FIT_CLASS width used min-w-full resolving against
   shrink-wrapped wrappers (no constraint ever). Now: group gets w-full when fit=width, each
   PageImage wrapper gets w-full (w-1/2 in a spread), img w-full h-auto; original is
   max-w-none object-none (intrinsic pixels, pannable); height got w-auto. Escape now closes
   the open settings/chapters sheet before leaving the chapter (states added to the keydown
   effect deps).
8. profile Change-name: aria-label now starts with the visible text ("Name — Change name").

Claims NOT reproduced: stylelint runs clean here (their env's node_modules; ours is green);
ESLint genuinely absent (lint script exists but no dep) - deliberately NOT bolted on this
late (would flag the whole codebase untested); axe-in-CI also deferred - both are
recommendations, not regressions. Watch page has no screenshot strip (only the anime page).

Gates: tsc 0, main+web suites green (run twice, before/after the last patch round),
design-lint + stylelint green, boot smoke over CDP: boots, lang=en synced, exactly one h1.
CI green x2 (both branches' runs), artifacts delivered, "Продолжить просмотр" verified inside
the shipped APK bundle. Reader fit modes verified by code analysis only - no live manga read
was run this session (budget); re-check fit-width/original on a real device when convenient.

## Session 2026-12-27 (part 32): the quality campaign, pass one (9a7430d)

The user asked for the whole app to be tested with real repos until everything is fixed for
good, even across sessions. Resolved the named repos: pbakaus/impeccable (131k stars,
design vocabulary + CDP detector), heydamir/unslop (34k, nine-pass redline methodology),
erkamyaman/unslop-anything (read; same family). Cloned under /home/z/my-project/reference/.
build-your-own-x is a from-scratch tutorial list (reference only, not a test tool); the
"reverse engineer anything" search returns security RE tooling (Ghidra) - not applicable to
a web app; the closest workable substitute for logic testing = the app's own vitest suites
+ coverage + the scanners. shadcn/ui = patterns reference, not a runnable test for an
existing app.

THE FOUR-SCANNER SETUP (all persisted in hibiki/scripts/):
1. ESLint (the deferred audit item): eslint.config.js flat config, typescript-eslint
   recommended + react-hooks classic rules. First source-only run: 196 findings. All fixed:
   5 rethrows now chain {cause}, 13 broken memoizations (const rows = data ?? [] busting
   every memo) wrapped in useMemo, real stale-deps fixed (BottomSheet instant, VP
   skipCountdownSeconds + media-wiring deps, watch presence ids, sources selectSource ->
   useCallback), no-useless-assignments, prefer-const, this-alias iterator -> arrow,
   useless regex escapes, WatchFrameCard any (kept, disable documents the router inference
   limit), BOM literals -> \uFEFF, MOJIBAKE comments repaired (anime route had UTF-8 read
   as latin-1 across 10 lines), theme-init catch, stale disables removed. The
   compiler-grade react-hooks v6 rules (refs/immutability/purity/set-state-in-effect/
   preserve-manual-memoization/incompatible-library) are documented OFF: they reject the
   deliberate imperative architecture (JellySlider springs in render, VideoPlayer's
   ref-mirrored stream callbacks - the file's own comments argue the case). Gate: eslint
   exits 0.
2. axe-core (the deferred audit item): scripts/a11y-scan.mjs boots the built app, injects
   axe.min.js, walks routes via hash navigation at 1440x900 and, for the phone pass,
   emulates 390x844 + injects the Android build's html.mobile class as a new-document
   script (null-safe: documentElement is null at document creation - the naive version
   caused an uncaught error and the detector caught it; the harness now verifies the class
   applied and cleans up after itself). RESULT after fixes: 0 violations on 9 routes x 2
   layouts (18 scans). Fixes: empty home sr-only h1; WatchStyle allTime + phone chart date
   labels contrast; 8 unnamed BackgroundThemeSwatch presets -> 8 new locale keys
   (sunset/candy/violet/ocean/aurora/forest/gold/midnight in en/ru/uk).
3. impeccable detect (--cdp): first run found 9.5px functional badges (sources kind/APK
   chips + SelectDropdown badge -> 11px), text-accent-fg/70 library count at 4.2:1 -> full
   accent-fg, a one-word straggler ("app.") in the brandHint -> last two words bound with
   NBSP in all three locales + text-wrap:pretty on settings hint paragraphs. Re-verified:
   CLEAN on /, /catalog, /sources, /library, /profile, /settings.
4. unslop signs (scripts/unslop-scan.py): greppable half of signs.md. Clean: no gradient
   text, no colored glows, no animate-ping, no 800/900 weights, no italic emphasis, no hard
   offsets, no hype words, no exclamation marks in en/ru/uk copy. Fixed: transition-all x2
   -> named (onboarding dots, profile week dots), text-[10.5px] x5 -> 11px (MobileHero/
   MobileUpdateSheet eyebrows, WatchStyle SVG labels, MobileTabBar, Onboarding). KEPT AS
   COMMITTED DESIGN (documented): image scrims, subtle 1.5-2% poster hover:scale (the app's
   interaction motif), typographic star glyphs (text-color, not emoji), StreakBadge's
   celebration sparkle.

LIVE-APP SETUP DISCOVERIES THIS SESSION: fresh profile boots to onboarding (drive it via
cdp-eval clicks; sources.install works via API: marketplace(fetch default repo) ->
install(extension, originUrl); the default repo (akkirrai1337/hibiki-sources) has 25 ANIME
sources, no manga; ALL source sites are network-blocked from this sandbox (search errors
"Unknown"), so anime/manga detail + watch + reader routes cannot be scanned with content
here - the APK-host chain (scripts/keiyoushi-test) remains the way to get manga content on
desktop for a future pass. One transient "Failed to fetch dynamically imported module" on
downloads/profile chunks was a Chromium module-map cache flake after reload - not
reproducible on fresh boot, not a product bug.

LOGIC COVERAGE: core suite under v8 coverage: 80.6% stmts / 81.4% branch overall. The
glaring hole was core/api/extensions.ts at 5.7% (the install/update/repair orchestration) ->
new src/core/api/extensions.test.ts, 11 tests covering repairMissingResolverDependencies
(missing/retired/absent resolvers, offline repository tolerance, per-resolver failure
tolerance) and createExtensionsApi (JS install + notify, resolver dependency install + its
failure tolerance, APK refusal without host, APK/JS uninstall, installedVersions snapshot).
Low-coverage backlog for later passes: api/sources.ts 67%, api/manga.ts 58%,
extensions/dispatch.ts 54%, recommendations 53%, tracking 22%, skipTimes 31%, titleLogo 48%.

GATES: typecheck, eslint, design-lint, stylelint, test:main (531), web (389) - all green.
CI green x2 on 9a7430d (both branch pushes), artifacts delivered with the new locale keys
verified inside the APK. PUSHED to ui-audit-fixes + custom @ 9a7430d.

## Session 2026-12-28 (part 33): the campaign's second pass (f477696 + 23dd4ca)

1. COVERAGE BACKLOG, THE THREE WORST FILES: api/manga.ts 58%->94% stmts (downloaded rows,
   offline page serving, pause/resume keeping pages, queue cancel-before-start, duplicate-start
   dedupe, 429 burst backoff, progress removal - over a real migrated DB), extensions/dispatch.ts
   54%->100% (every provider method's convention), api/sources.ts 67%->95% (offline fallbacks,
   activity-sync gating).
2. THE BUG THE NEW TESTS CAUGHT (the best kind of finding): a downloaded chapter's FOLDER was
   derived twice - written under the job's mangaTitle, read back under the title cache's name
   (row.mangaId as the uncached fallback, even worse). An upstream rename made the reader miss
   the pages (silent refetch online, error offline) and removal orphan the files. FIX: migration
   0025_chapter_dir records the folder in the row (nullable; old rows keep the old derivation,
   which is what the read side did anyway); a resumed run REUSES the recorded folder so a rename
   between runs cannot split a chapter across two folders. heal.test updated: a 0023-era DB now
   applies 0025 but still skips 0024 - the heal's job unchanged.
3. THE LIVE CONTENT-ROUTE SCAN (session 32's blocked item, now real):
   scripts/live-content-scan.mjs boots Xvfb + the app in ONE process tree (background processes
   die between shell calls - and an old instance holds the single-instance lock, so pkill ALL
   electron first), drives onboarding (click last button twice), then installs MangaDex over the
   seeded keiyoushi repo and AniLiberty over the default one, and axe + tiny-text scans the four
   content routes WITH content. ALL CLEAN after the fixes below. GOTCHAS that cost an hour:
   MangaDex title ids CONTAIN slashes ("/manga/<uuid>") - TanStack encodes every Link param
   (interpolatePath -> encodeURIComponent), so a raw location.hash must encodeURIComponent each
   param or the route 404s and the scan measures Not Found; a dumb "click last button" on the
   home page opens the ACHIEVEMENT modal, which portals globally and rides along to every route
   (close any [aria-modal] before each scan or the findings belong to the dialog).
4. WHAT THE FIRST LIVE PASS FOUND, ALL FIXED: the player chrome's icon buttons were unnamed
   (axe critical, 8 nodes on watch): back, both play/pause, prev/next, PiP, settings, fullscreen,
   episodes-list - all named now (new keys watch.player.settings/.fullscreen x3 locales); the
   reader and watch routes had no h1 (sr-only ones added: "Reading: <chapter>" via new
   manga.reader.heading / "<title>: <episode>"); JellySlider hardened per the harden playbook's
   interrupted-gestures item (lostpointercapture ends the drag cleanly - gated on a synchronous
   ref, because pointerup's own release also fires it and a stale closure would double-run the
   drag-end bookkeeping; releasePointerCapture is guarded by hasPointerCapture so an up after a
   cancel no longer throws).
5. LIVE-VERIFIED THIS SESSION (the standing asks): all 5 seeded repositories' indexes reachable
   (25 + 279 + 2 + 6 + keiyoushi entries); MangaDex installs + searches (6 titles) + chapters
   (8) + the READER renders real pages; AniLiberty searches (5 titles) + playback groups + the
   watch route renders a real episode's player.

6. THE PHONE PASS (--mobile on the same harness): manga-title, reader CLEAN; two more real
   findings, both fixed: the mobile player's top actions (subtitles, episodes, settings) were
   unnamed - named now; and the anime title page's floating top bar portals to body outside
   every landmark - it is a <nav aria-label> now (detail.pageActions x3 locales; the section's
   keys are NOT alphabetically ordered - insert with a text-level edit, a json round-trip with
   sorted() reflows the whole section into a 111-line diff).
   LESSON that keeps repeating: THE SANDBOX RECYCLED MID-SESSION again (hibiki/ wiped right
   after a live scan; everything committed was safe on GitHub - only two unapplied fixes had
   to be redone). Commit early, commit often; the harness scripts live in the repo for exactly
   this reason. Also: a fresh clone's working tree can flip file modes (100755/644) - set
   core.fileMode false or every diff shows 873 mode-churn files.

Gates: tsc 0, eslint 0, design-lint + stylelint green, main 563 + 3 skips, web 389. CI green x2
(23dd4ca); both artifacts delivered ("Player settings" verified inside the shipped APK bundle).

## Session 2026-01-01/02 (part 34): the phone pass lands, then CI breaks on someone else's rebuild

1. The --mobile pass's two findings fixed (mobile top actions named; the anime title page's
   floating bar is a <nav aria-label> of its own, detail.pageActions x3 locales) - re-verified
   clean live on the phone emulation. 79d7231.
2. THE REBUILT-EXTENSION BREAK (815ea77): 79d7231's windows-installer failed - and so had the
   PARALLEL foundation branch's runs (same root cause; that branch is someone else's Figma
   rebuild of the detail page - its failures are NOT its own bugs). keiyoushi/yuzono rotated
   their extension builds; the workflow resolves AchyManga/Cin.blue/MissAV LIVE from the
   repos, so CI silently moved to fixtures built against extensions-lib 18:
   - coroutines: the new builds call runBlockingK$default(context, fn, int, obj) - a 4-param
     intrinsic. PROVEN by javap over both jars: 1.10.2 has no runBlockingK at all, 1.11.0 has
     exactly that signature. Host -> coroutines 1.11.0.
   - MPVStreamable: MissAV's newest build implements extensions-lib 18's new interface.
     Added VERBATIM to the bundled source API (android/app/.../animesource/model/
     MPVStreamable.kt, shared by the phone and the host; @AnimiruOnly left off - not
     runtime-retained). Old extensions keep working (an additive interface changes nothing).
   - Local proof before push: 98/98 host tests, all six fixtures load (AchyManga 2, Cin.blue 4,
     MissAV 1, MangaDex 62, MangaMillion 108, WeebCentral 1). CI green x2; MPVStreamable
     verified present in the SHIPPED APK's dex (a Kotlin class never shows in the JS-marker
     check - grep the dex for it).
   - ENVIRONMENT: Maven Central rate-limits this IP in bursts (429); scripts/mirror.init.gradle
     (NOT part of the build) resolves gradle through Aliyun's mirror when it does. And the
     recycle RESTORED previously-deleted files in download/ (a snapshot, not the live tree) -
     re-clean superseded pairs after any recycle, do not trust the earlier rm.

Gates at push (815ea77): tsc 0, eslint 0, design + stylelint green, main 560-563 (3-6
environment-dependent skips), web 389, host 98/98. CI green x2. Artifacts delivered:
Grimwore-3.4.0-815ea77.apk / -setup.exe.

NEXT SESSIONS (the campaign continues):
- coverage backlog, next tier: recommendations (53%), tracking (22%), skipTimes (31%),
  titleLogo (48%), api/sources.ts remaining branch gaps.
- impeccable's polish playbook as the final visual pass over the content routes (now that the
  harness can reach them with content); the phone (mobile-class) variant of the same scans.
- the unslop signs scan's KEPT-AS-DESIGN list should be revisited once with the user's eyes.
- harness scripts (a11y-scan, live-content-scan, unslop-scan) are CI candidates if a headless
  runner with source access ever exists; today they need this sandbox's network.
