# Incident context — downloaded-episode playback failures on Android

**This file is the durable memory of the debugging effort on "downloaded video above ~1 GB does not play".**
Read it top to bottom before touching anything in this area. Update it after every session that changes
the relevant code or learns a new fact. It lives in the repo on purpose: the dev sandbox gets recycled,
and every re-derivation of this history costs an hour.

## The bug, in one paragraph

The user downloads video episodes in the app (HLS sources → one concatenated `.ts`/`.m4s` file plus
per-segment spans; DIRECT_MP4 sources → one `.mp4`). Small episodes (~134 MB) play offline; anything
above roughly 1 GB fails to start playback. Failures persisted across three shipped APKs; fix #4
(loopback FilesServer, this session) addresses the identified root cause - the WebView's broken
handling of intercepted media responses - and is pending the user's device verification.

## Verified facts (do not re-derive)

1. **LocalFiles.java is logically correct and reachable in wiring.** Serves `/_capacitor_file_/…`
   from `filesDir` with true seeked 206s; all-`long` math; correct Content-Length/Content-Range.
   `MainActivity` swaps `HibikiWebViewClient` (which checks LocalFiles *ahead* of Capacitor's
   handler) after `super.onCreate()` and reloads. Downloads live at `filesDir/downloads/...` so the
   `filesDir` guard passes. Java audit done in this session (2026-12-20), line by line.
2. **Capacitor's own handler is broken, in 8.x AND in current 9.2.0/main.** Verified from the real
   sources (npm tarball 9.2.0 + GitHub main): on a Range request it returns 206 + a plausible
   Content-Range but **streams the file from byte 0** (never seeks), uses 32-bit `int`
   (`available()`, `Integer.parseInt`), and guesses MIME by consuming stream bytes. Any playback
   that needs byte 0 only (single whole-file fragment, from offset 0) still works through it.
3. **The app's TS-side logic chain is proven at 1.5 GB scale in Node.** Real ffmpeg-made 1.53 GB
   MPEG-TS, real hls.js 1.7.1, the app's own `localFileLink`-equivalent playlist builders, the app's
   loader stack (videoCache bypass, streamRebase pass-through, proxied loader same-origin guard),
   faithful LocalFiles-semantics server: all fragment shapes pass (many-segment spans, legacy 8 MB
   chunks, single giant span split at 32 MB, deep start past 1 GiB, fMP4 + `#EXT-X-MAP`, separate
   audio through `separateAudioMaster` + synthetic manifest loader). Harnesses: `tools/giant-span-verify.mjs`,
   `tools/fmp4-verify.mjs`, `tools/audio-verify.mjs` (plus older `scripts/largefile-test/` in the sandbox).
4. **The 134 MB "worked" data point never proved LocalFiles was serving.** Its single whole-file
   fragment starts at byte 0 — the one request shape Capacitor's broken handler answers correctly by
   accident. Do not use "134 MB worked" as evidence the serving layer is fine.
5. **Upstream (akkirrai1337/hibiki) fixed the same symptom in v4.0.0**, commit `8b8c8472` "Player: a
   downloaded episode loads in pieces, not as one whole file" (first frame 3.8s→0.35s, renderer
   memory 1370→125 MB on a 590 MB episode). Their approach: **runtime TS scanning** —
   `localSegments.ts` reads ~512 KB windows around expected cut points via Range requests, finds
   program-table + key-picture joins, builds the BYTERANGE playlist from cuts. They did NOT touch
   Android file serving; they also moved to Capacitor 9 in v4.0.0. Their fix working on device (with
   Capacitor 9's still-broken handler!) implies their Range probes *do* get correct answers on
   device — unexplained tension with fact 2 that deserves a second look (see Open questions).

## Architecture (who serves what, on Android)

- Page origin: `https://localhost` (Capacitor default hostname + `androidScheme` https).
- **Downloaded playback now goes through FilesServer** (fix #4): `http://127.0.0.1:48655/f/<encoded path>`,
  a real NanoHTTPD socket (the library was already bundled for APK extensions - zero added weight).
  Started from `HibikiFilesPlugin.dataDir()` (the platform's first plugin call); base URL probed
  once in `createAndroidPlatform` (`filesServerUrl`); `bootstrap.ts` builds file URLs with
  `encodeFilePath` (per-byte percent encoding, matching Java's `urlFor`). Loopback URLs are
  exempted from the stream proxy (`streamProxy.ts`) and the video cache (`videoCache.ts` segmentKey).
  CSP already allows `http:` in connect-src/media-src; cleartext to 127.0.0.1 was already permitted
  (sync). LocalFiles' interception remains as fallback when the server cannot start.
- `Capacitor.convertFileSrc(path)` → `https://localhost/_capacitor_file_<path>` — **no
  percent-encoding of the path** (native-bridge.js `convertFileSrcServerUrl`). `Uri.getPath()`
  decodes `%XX` back. Titles with `#`/`?`/`%` in them are a known-untested hole (sanitizeFilename
  only strips `\/:*?"<>|` and whitespace).
- `HibikiWebViewClient.shouldInterceptRequest` order: `/_hibiki/stream` (StreamProxy, live streams)
  → `/_hibiki/bridge/` → APK images → **LocalFiles** (app files) → WebImageProxy →
  Capacitor's handler (WebViewLocalServer, broken Range, fact 2).
- Downloaded playback: watch route `localFileLink` builds `data:`-URL playlists with
  `#EXT-X-BYTERANGE` fragments over `/_capacitor_file_/...`; hls.js (progressive mode on Android)
  loads fragments → LocalFiles must answer seeked 206s.
- Downloads: core `downloads.ts` (`downloadHls` appends segments, records spans; `downloadDirect`
  for MP4 with Range-resume). Android write path: `HibikiDownloadsPlugin.pipe` (spools to
  `<file>.part` since the giant-span fix). DB row (`downloaded_episodes.parts`) carries spans.
- `getForEpisode` re-probes file sizes via `files.stat` (long-safe) at playback time.

## Fix history (each shipped, each did not cure the >1 GB case)

| APK | Theory fixed | Commit(s) |
| --- | --- | --- |
| #1 | Capacitor handler broken → LocalFiles.java | `3c92286` (pre-recycle) |
| #2 | 2 GB int walls + whole-file fragment memory → recorded spans + BYTERANGE playlists + videoCache bypass | `5bd17b1` |
| #3 | Single-giant-span movie → split at `MAX_FRAGMENT_BYTES` 32 MB; download spool | `ae2e306` |

Each fix is individually correct (Node-verified at scale where testable) and they compose. The
>1 GB device failure persists. **Conclusion so far: the failure lives in a layer the Node harness
cannot run** — the on-device WebView/interception behavior, or an untested request shape.

## Open questions (ranked)

1. **Does Android WebView actually stream a >1 GB `WebResourceResponse` (intercepted) to a media
   element / XHR `arraybuffer` reader without buffering it whole?** Chromium reads intercepted
   responses via its own IPC; there are long-standing reports of interception being memory-bound.
   If WebView buffers, NO playlist design survives — the only escape is not going through
   `shouldInterceptRequest` for file bytes.
2. **How does upstream's v4.0.0 scanner work on device with Capacitor 9's broken Range handler?**
   Either (a) their `/_capacitor_file_/` requests somehow don't hit that branch, (b) the scanner
   fails and falls back silently on device too (their fix then only helps desktop), or (c) something
   else serves. Worth a focused diff of upstream's `useWatchLink` + Capacitor 9's Bridge setup.
   **Do not assume upstream's fix works on Android without evidence.**
3. **What exactly does the player see on device?** The app's player logs (`trace()` in VideoPlayer)
   export from Settings; a failing session's log would name the failing layer (loader errors,
   bufferAppendNoProgress loops, demux errors). Ask the user for an exported log before the next
   theory round if possible.
4. **DIRECT_MP4 >1 GB**: `video.src` = `/_capacitor_file_/...` → the WebView *media stack* (not
   hls.js) issues Range requests through interception. Untested end to end; same open question 1.
5. **Suffix/open-ended ranges, 416s, multi-range** from the media stack: LocalFiles handles them
   per spec, but no test drives the *real* Chromium media stack's exact request sequence.

## Theories not yet ruled out (as of 2026-12-20)

- WebView caps/buffers large intercepted responses (fits every symptom; needs on-device evidence).
- Media stack's Range sequence hits a LocalFiles edge case at >1 GB offsets (int math is clean;
  request shapes untested against real Chromium).
- User's specific source serves an exotic container/codec that fails only at movie scale (needs
  the user's exported log or the file itself).

## How to build / test

- CI (`.github/workflows/android-apk.yml`) builds the signed APK on every push to `custom`; the
  artifact is `app-release.apk`. Keystore + secrets already configured.
- Node verification harnesses: `node tools/giant-span-verify.mjs [file.ts]`,
  `node tools/audio-verify.mjs [dir]`, `node tools/fmp4-verify.mjs [dir]` — run from repo root
  after `npm install`. Each needs an ffmpeg-made fixture (commands in the harness headers).
- Unit tests: `npm test` (renderer) and `npm run test:main` (core) — all green as of the last
  push; `tools/*-verify.mjs` are manual-scale checks, not CI.
- Sandbox restore: `git clone https://github.com/iruzen-sensei/Grimwore app/hibiki && git checkout
  custom` (token at `/home/z/my-project/scripts/.gh-token`, do not print it).

## Rules for the next session

1. Read this file first. Update it as facts land.
2. Prefer evidence over theory: harness > code-reading > upstream-diff > guessing.
3. Keep the app light: no new dependencies, no bundled ffmpeg/muxers, minimal surface. The user
   asked for thorough audits *and* a small fast app.
4. Anything verified belongs in "Verified facts" with the how.


## Manga support feature (in progress, started 2026-12-20)

**Goal**: Mihon-style manga reading - manga APK extensions (keiyoushi repo, 1733 extensions, all lib 1.6)
install and work beside anime ones: manga on home/catalog, title page with chapter list, a reader
(webtoon + paged LTR/RTL), chapter downloads, read progress. UI must feel native to the app.

### DONE (all compiles clean: `bash /home/z/my-project/scripts/kotlin-typecheck.sh` → 132 files)

**Kotlin - manga source API** (`android/.../eu/kanade/tachiyomi/source/`): ported WHOLESALE from
Mihon's app-side source-api (mihonapp/mihon `source-api/src/main/kotlin/eu/kanade/tachiyomi/source/`,
fetched to /tmp/mihon-app): Source, CatalogueSource (deprecated Rx wrapper), ConfigurableSource,
SourceFactory, UnmeteredSource, ResolvableSource, HttpSource, ParsedHttpSource, models SManga(+Impl
with Tracker/ReadingMode/ContentRating/Rating/Stats/ExternalLink/ExtraInfo nested classes),
SChapter(+Impl with ContentAccess/Thumbnail/Stats/volume/number), Page (State flows + legacy ctors),
SMangaUpdate, MangasPage, Filter, FilterList, UpdateStrategy, network/ProgressListener (new).
Substitutions: NetworkHelper.instance() not injectLazy, repo's awaitSingle (eu.kanade.tachiyomi.util),
no mihon.core/compose. Old typealiases SManga=SAnime/UpdateStrategy removed; AnimesPage.mangas and
SAnime's UpdateStrategy import fixed. **Verified**: scripts/dex-crosscheck.py against real APKs
(Manganato, MangaKakalot: 0 missing; Mangadex: only its own class). APKs in /tmp (manganato.apk etc).

**Kotlin - app plumbing** (`android/.../app/hibiki/apk/`):
- ApkExtensionStore: kind field (ApkExtensionKind ANIME/MANGA), feature "tachiyomi.extension",
  metadata tachiyomi.extension.class/.nsfw, SUPPORTED_MANGA_API_VERSIONS = 1..6.
- ApkSourceRegistry: mangaAdapter(), manga load path (SourceFactory/CatalogueSource, manga
  classloader parent = Source::class.java.classLoader), LoadedApkExtension.mangaAdapters.
- ApkMangaSourceAdapter (NEW): id prefix "apkm:<mihon id>" (anime is "apk:"), info() with
  kind:"manga" + MANGA capability, search/latest (offset-paginated cache, filters), getById
  (getMangaUpdate fetchDetails), chapterList (number/name/scanlator/date), pageList (imageUrl or
  url through ApkImageProxy), toTitle (status/genres/readingDirection/author), guarded() timeouts.
- ApkMangaFilters (NEW): mirror of ApkFilters on manga Filter hierarchy (position ids, same
  placeholder regex, same apply encoding: Select=index-string, Sort={include/exclude:[i]},
  Text=string, CheckBox="on", groups JSONArray/JSONObject).
- ApkPreferences: overloaded for both adapter kinds (manga prefs file source_<mihon id>).
- ApkImageProxy: resolves apkm: adapters for headers too.
- HibikiApkPlugin: readMangaSettings/writeMangaSetting/searchManga/latestManga/getMangaById/
  chapterList/pageList/filterMangaCatalog; describe() lists manga sources + sourceIds both kinds.

**Desktop apk-host parity**: build.gradle.kts syncs manga adapter+filters; ExtensionStore kind
detection (MANGA_* consts, kind field in ApkManifest+InstalledApkExtension); ExtensionLoader
mangaClassLoader/createMangaSources/mangaAdapters; SourceRegistry mangaAdapter+kind branch;
Server.kt call() routes "apkm:" ids with methods search/latest/getById/getChapterList/getPageList/
filterCatalog/readSettings/writeSetting; ApkHost.mangaAdapter + describe.

**Tooling**: scripts/kotlin-typecheck.sh (kotlinc 2.2.10 at /tmp/kotlin-check/kotlinc222, android.jar
platform-36, libs in /tmp/kotlin-check/libs - jars: okhttp-jvm 5.3.2, rxjava, jsoup, injekt-api
(jitpack injekt-api-4135455a2a), kotlinx-serialization 1.7.3 (NOT 1.11 - metadata 2.3), coroutines,
nanohttpd, dnsoverhttps 4.12.0, quickjs, androidx-core, pref-classes). If /tmp is recycled,
re-download per the script's jar list. scripts/dex-crosscheck.py (dex refs vs compiled classes).
scripts/axml-dump.py (binary manifest strings).

### TODO (next session, in order)

1. **TS shared** (src/shared/types.ts): SourceInfo.kind?: "anime"|"manga"; MangaChapter
   {id, number, title, scanlator?, dateUploadedMs?}; MangaPage {index, url}; ReadProgress
   {sourceId, mangaId, chapterId, page, pages, read, readAtMs}; DownloadedChapter. New
   SourceCapability "MANGA". hibikiApi.ts: hibiki.manga.* (chapters, pages, readProgress CRUD,
   downloadedChapters) or fold into existing sections.
2. **DB** (src/core/db/schema.ts + drizzle-kit generate): read_progress table PK (sourceId,
   mangaId, chapterId) with page/pages/read/updatedAt; downloaded_chapters table PK (sourceId,
   mangaId, chapterId) with pageCount, directory path, sizes, downloadedAt. Migration 0023;
   Android bundles via import.meta.glob (automatic).
3. **Core**: src/core/api/manga.ts (createMangaApi): chapters(sourceId, mangaId) → runtime
   getChapterList, pages(sourceId, mangaId, chapterId) → getPageList, with offline cache (like
   cached_playback_groups); read progress CRUD (like library.ts progress); manga download engine
   (image files into downloads/<title>/<chapter>/NNN.{ext} via http port, queue like downloads.ts,
   DownloadProgress events on IPC.downloadsProgress, getForChapter read-back); wire into
   createCoreApi, bootstrap android downloads section.
4. **Runtime routing** (src/core/extensions/): methods.ts add getChapterList/getPageList;
   dispatch.ts invokeProvider cases; runtime.ts wrappers (isApkMangaSource check by "apkm:" prefix);
   android/index.ts apkSources.call cases → HibikiApk chapterList/pageList/searchManga/etc
   (method names from HibikiApkPlugin); electron apkHost client parity (apk-host.test.ts pins).
5. **Renderer**: routes manga.$sourceId.$mangaId.tsx (clone anime detail page: chapter tiles like
   EpisodeChip with read state, download buttons, continue button); read.$sourceId.$mangaId.
   $chapterId.tsx reader (keyed page, webtoon vertical list + paged horizontal, tap zones, preload
   3 pages, progress save on exit, next-chapter); AnimeCard → kind-aware link; catalog/home mixed
   listings (continue-reading row from read progress); downloads page kind support; __root.tsx
   back handling for /read/; MobileTabBar ownership; i18n ru/en/uk (ru is fallback - keep filled).
   Design: PosterCard/PosterGrid/Section/EpisodeChip/Modal/BottomSheet idioms, motion/react
   springs (stiffness 420-500 damping 32-45, no scale on text panels), lucide-react icons.
6. Tests: JVM fake manga source test; core manga api test; typecheck + npm test + test:main.
7. CONTEXT.md/CUSTOMIZATIONS.md rows; push; CI (JVM tests now run per build); deliver APK.

### Key design decisions already made
- Manga source ids: "apkm:<unsigned long>" - never collide with anime "apk:".
- Extension kind: from APK uses-feature; anime OR manga, never both.
- Manga API version gate 1..6 (all wild extensions are 1.6).
- Chapter identity: (sourceId, mangaId, chapterId) mirroring episode triple.
- Reader route mirrors watch route's role (param route, not persisted).


## Manga support part 2 — DONE (a3a6620, 2026-12-20)

Everything in the part-1 TODO above is implemented and shipped in download/hibiki-3.4.0-manga.apk
(CI green; manga classes verified present in the shipped dex). Summary of where things live now:

- Shared: MANGA capability + kind, manga types + ChapterDownloadRequest (src/shared/types.ts),
  hibiki.manga in hibikiApi.ts, IPC handles manga:* in shared/ipc.ts.
- DB: read_progress / downloaded_chapters / cached_chapters (schema.ts, migration 0023_manga_reading).
- Core: src/core/api/manga.ts (progress CRUD + continue-reading rollup with same-ms tie-break,
  chaptersOf with offline cache, pagesOf serving downloads from disk, chapter download engine:
  2 concurrent, page-at-a-time events on downloadsProgress, row written per page so partial
  downloads stay offline-readable; files under downloads/<manga>/<chapter>/NNNN.ext).
- Runtime: getChapterList/getPageList (shareRead); isApkSource covers apkm:; android port routes
  to HibikiApk searchManga/latestManga/getMangaById/chapterList/pageList/filterMangaCatalog/
  readMangaSettings/writeMangaSetting; electron apkHost routes getChapterList/getPageList (the
  desktop Server.kt branches on the apkm: prefix); preload + main/ipc/manga.ts registered.
- Renderer: routes/manga.$sourceId.$mangaId.tsx (chapter grid, unread filter, continue button,
  per-chapter downloads + context menu, mobile bottom sheet), routes/read.$sourceId.$mangaId.
  $chapterId.tsx (webtoon scroll + paged LTR/RTL with tap zones, preload ±2/+3, resume, auto-read
  on last page, next/prev chapter, settings persisted in localStorage hibiki-reader-settings),
  lib/titleRoute.ts (kind-aware card links), home Continue-reading row (cachedTitles lookup,
  native card progress bar), downloads page MangaCard/ChapterRow + removal flow, __root back
  handling + isWatching covers /read/ + route preloads, main.tsx /read/ startup redirect,
  sources.tsx MANGA capability (BookOpen icon), en/ru/uk strings under manga.* + sources.capability.manga.
- Tests: src/core/api/manga.test.ts (7, over real migrated node:sqlite); suites 335 + 452 green.
- Tooling: scripts/kotlin-rig-setup.sh rebuilds the kotlinc typecheck rig after a recycle.

Known follow-ups (deliberately not done): reader zoom/pinch (img is object-contain only), manga in
library/history merge (library rows work - a manga is a title - but history entries don't record
reading), chapter-update bell (newEpisodes is episodes-only), JS-source manga (dispatch cases
exist; no JS source serves manga yet).


## Windows build — DONE (9fb0670, 2026-12-20)

The manga build ships for Windows too. New `.github/workflows/windows-installer.yml` mirrors the
official release job (windows-latest because better-sqlite3 is native, npm ci, typecheck, tests,
`apk-host: ./gradlew bundle -PbundleName=x64`, `npm run build -- --publish never`, NSIS artifact
`hibiki-windows-setup.exe`). Compat verified before building: locateApkHost resolves the bundled
Java on win32; the host compiles the Android tree's own ApkMangaSourceAdapter (so page images are
proxied through ApkImageProxy on desktop exactly as on Android); the hibiki-download:// protocol
handles Windows C:\ paths by design.

Two fixes came out of it: (1) the download protocol now serves real MIME types for the images a
downloaded manga chapter reads from disk (was video/mp2t for everything non-mp4/vtt); (2) the
Windows run was the first compile of the apk-host since the manga layer and exposed a stray
half-line in ExtensionStore.install's API check that broke the class parse (88 cascade errors) -
removed; the host clean-compiles and its 82 JVM tests pass (JDK21 at /tmp/jdk21 via
`JAVA_HOME=/tmp/jdk21 ./gradlew test` in apk-host/).

## Download accelerator (d58a378, 2026-12-20)

Settings > Network has a new "Connections per download" (1-8, default 4, all three locales).
core/api/downloadParallel.ts is the engine: worker pool over N connections, each piece into its
own spool `<target>.<index>.part`, one stitcher appending in order. Three users:
- HLS episodes: segments in parallel; spans recorded in the stitcher; piece 0 renames into the
  target, the rest appendSpool. Fresh runs clear stale spools first (a spool is only trusted
  within a run).
- Manga chapters: pages in parallel (each page IS its final file; appendPiece is bookkeeping).
- DIRECT_MP4: HEAD probe (accept-ranges + content-length), remainder split into 8 MiB ranges
  (max 64 chunks), fetched in parallel; any non-206 falls back to singleConnection which resumes
  from the stitched progress. GOTCHA that cost an hour: singleConnection must read
  state.bytesReceived at CALL time (capturing `resuming` at function entry made the fallback
  fetch without a Range header and restart from byte 0 = corrupted resume).
FilesPort gained optional appendFile (Electron: fs.appendFile + rm; Android: HibikiFilesPlugin
appendFile, streamed 64 KiB copy). appendSpool() in downloadParallel.ts is the safe accessor
with a read-merge-write fallback for test platforms. Spool cleanup lists the target's directory
and matches `<base>.<n>.part`.
Tests live in downloadParallel.test.ts (6), downloads.test.ts (5 new incl. both fallbacks),
manga.test.ts (1 new; setup() now takes fetchToFile override and has a real stat/rename).

## Manga repositories + Komikku indexes + speed readout (7c7b329, 2026-12-20)

Preinstalled repositories now: hibiki-sources, yuzono/anime-repo (anime APK),
yuzono/manga-repo (Mihon manga APK), yuzono/cursed-manga-repo (Komikku format).
- The cursed repo's index is `{name, extensionList: {extensions: [...]}}` with
  packageName/resources.apkUrl/contentWarning - parsed by komikkuIndexEntries() in
  marketplace.ts. Aniyomi/Mihon array indexes still take the apkIndexEntries() path.
- Capabilities come from the package namespace: `.animeextension.` => PLAYBACK, else MANGA
  (isAnimeApkPackage). The installed source's Kotlin-side info() is the real authority.
- seedOnce() now accepts a string[] sharing one marker - the two manga repos seed together;
  the marker is only written after the whole group, so removal still sticks.
- DownloadProgress.speedBytesPerSecond: 5s rolling window (speedOf() in downloads.ts), fed by
  appendPiece byteLength (HLS + MP4 chunks) and singleConnection's onProgress delta; shown via
  formatSpeed() (src/renderer/src/lib/formatSpeed.ts) beside the percent in the downloads panel.

## keiyoushi repository fix + AGENT-STATE memory (05449d3, 2026-12-20)

Why "Add repository" failed for keiyoushi: guides hand out `.../extensions/repo/index.min.json`
(keiyoushi publishes none - only `index.json`), and a 404ing direct raw URL was a hard fail; their
README's `index.pb` (protobuf) fetched but could not parse. Fixes: `rawIndexSiblings()` gives a
raw index URL its sibling spellings; `resolveRepositoryUrl()` tries every candidate; `repositoryKey()`
folds the .pb/.min.json/.json spellings into one identity; `github.com/o/r/raw/<ref>/<path>` is
recognized. keiyoushi (1733 manga extensions, Komikku format) is preinstalled with its own seeding
marker `apk-keiyoushi-repository-seeded`, so installs that already seeded the yuzono batch get it.

AGENT-STATE.md is the durable session memory (goals, progress table, processes, upstream-merge
playbook with the fork's crown jewels listed). Read it first every session; update it every session.
Upstream akkirrai1337/hibiki is wired as remote `upstream` (latest seen: 040b2bcf, unmerged).


## Session 2026-12-21: keiyoushi "sources fetch nothing" (f647cea + f75265f)

Root cause on Android: keiyoushi's newer extensions run a client-shape guard at first fetch -
the default OkHttp client must contain Cloudflare/UncaughtException/UserAgent interceptors and
must NOT contain IgnoreGzipInterceptor or BrotliInterceptor (they add their own
CompressionInterceptor, with a zstd DecompressionAlgorithm the host must provide). Fixed in
both NetworkHelpers + okhttp-zstd on both platforms. Verified live: real AchyManga extension
installed from the real keiyoushi release URL, loaded, sources answered.

Windows desktop: dex2jar + R8 leave bad class files. Four families repaired in JarFixer
(v3): invented frame type names (t1-t3), <clinit> self-instantiation (Object/Enum + synthesized
<init>, enum-aware), library-allocated coroutine state classes (allocation+ctor rewritten to the
state class, its <init> synthesized with the tail param), and exceptions inlined into state
classes (athrown as IllegalStateException). All repaired classes get COMPUTE_FRAMES with a
lenient getCommonSuperClass. One case remains (z.o: data-class + ArrayList share a dex
register) - needs register tracking; documented in AGENT-STATE as queued.

Seek delay on >1 GB downloads (f75265f): FilesServer's Range cap now scales with the file
(size/40 clamped 3-16 MB). A far seek into a 2 GB movie does ~4x fewer round trips; replies
stay bounded. FilesServerTest updated.

Items NOT done this session (time went to the keiyoushi debugging): separate manga section
(item 2), AI layer (item 4), UI polish (items 5+6). Plans recorded in AGENT-STATE.md.


## Session 2026-12-21 (part 3): thorough audit + tests (423fda8)

Deep test pass over everything from part 2. Audit -> 16 findings, 3 critical, all fixed:
1) AI config lost on restart (aiPrefsStore + aiSync, networkSync-shaped; key reopens blank by
   design, hint says stored one remains, host never returns it);
2) source isolation was one-way - lib/sourceKind.ts (pickSourceOfKind) is now the single rule
   used by home/catalog/search/spotlight/manga pages, and the sources page routes
   install/select/uninstall/highlight by kind;
3) no manga source switcher - MangaSourcePicker + kind-aware sources page.
Plus: 30s AI timeouts, friendly ai.* errors per locale, tab-bar owns prefix matching, manga
search/chips stay in-section, pool error states, manga catalog auto-load sentinel.

26 new tests across 5 files (sourceKind, uiStore, locales parity, ai timeouts, manga query
contracts). All gates green: tsc -b, 357+485, Android.


## Session 2026-12-21 (part 4): Windows locked-file installs (74e5e58)

The reported "Tried to overwrite the destination" was the final install step failing on a
locked file. Proven not our leak (fd-counting against real APKs); fixed with retries +
plain-words errors in ExtensionStore; JarFixer detection bug fixed; host :test now runs in CI
with real fixture APKs; Anime/Manga badges on sources cards. 92/92 host, 361+488 JS.
