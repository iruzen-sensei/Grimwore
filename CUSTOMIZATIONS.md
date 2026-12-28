# Your hibiki fork — customizations and updates

This is your own copy of [hibiki](https://github.com/akkirrai1337/hibiki) with
your changes, set up so the developer's future releases can be pulled in
without losing them.

## How it is set up

| Branch / remote | What it is |
| --- | --- |
| `foundation` | **your working branch since 2026-12-29** — cut from `f14ddf0`, the exact commit your 2026-12-24 APK was built from; all new changes are commits here |
| `custom` | the historical record — you rejected its 43 commits after `f14ddf0` (2026-12-29); never merge or cherry-pick from its newer history unless you ask for a change by name |
| `main` | a mirror of the developer's repository (never commit here) |
| tags `v3.4.0` … | the developer's releases |
| remote `upstream` | `github.com/akkirrai1337/hibiki` |

Your zip of v3.4.0 was byte-identical to the developer's `v3.4.0` git tag, so
this repository starts from that exact release, with the developer's full
commit history underneath — that history is what makes updates merge cleanly.

## Making changes

- Work on `foundation` only: `git checkout foundation`, edit, `git add -A`,
  `git commit`. (Ask your assistant to make changes — they will be committed
  to `foundation` too.)
- Keep commits small and focused, one topic per commit: small commits are far
  easier to carry across updates than one big one.
- Prefer adding new files over editing upstream files where you can — a new
  file can never conflict. When you must edit, keep the edits tight.
- `changelog.txt` describes what each release changed, handy when you want to
  know if an update touches an area you modified.

## Your changes so far

| Commit | What it does |
| --- | --- |
| `3c92286` | **Android: downloaded episodes now play offline.** New `android/…/LocalFiles.java` serves the app's own files (`/_capacitor_file_/…`) with correct `206 Partial Content` answers and extension-based MIME types, ahead of Capacitor's own handler, whose misaligned Range responses and stream-consuming MIME sniffing broke offline playback (MP4 seeks got misaligned bytes; `.ts` files lost their first bytes to MIME detection). Falls through to Capacitor for anything outside the app's private storage. |
| *(latest)* | **Downloaded episodes over 2 GB now play.** Two walls sat at the 32-bit boundary: Capacitor's old file server measured file sizes with a 32-bit `int` (2 GB max), and downloaded `.ts`/`.m4s` episodes played as one whole-file hls.js fragment that had to fit into WebView memory at once. Downloads now record each segment's byte range and duration (`videoSpans`/`audioSpans` in the DB row's `parts`), and playback builds a multi-fragment `#EXT-X-BYTERANGE` playlist from them (new `src/renderer/src/lib/downloadSpans.ts`), so a 3 GB movie streams in segment-sized pieces instead. Episodes downloaded before this change have no spans and fall back to fixed 8 MB chunks (safe: hls.js's TS demuxer re-syncs at any byte boundary; the player turns on hls.js's progressive demuxing for downloaded files so fMP4 chunks split mid-box also reassemble). The disk video cache also no longer caches a second copy of already-downloaded local files. Files changed: `src/shared/types.ts`, `src/core/api/downloads.ts`, `src/core/offlineCache.ts`, `src/renderer/src/lib/downloadSpans.ts` (new), the watch route's playlist builder, `VideoPlayer.tsx` (progressive), `lib/videoCache.ts`. |
| *(latest)* | **Downloaded episodes play through a real loopback server, not WebView interception.** Root cause of the >1 GB failures found: Android WebView handles `shouldInterceptRequest` responses differently from network ones - a video element's open-ended Range requests over an intercepted response are re-sent endlessly or answered misaligned, and movie-sized responses are buffered whole (Chromium issue 40739128; the same class of failure every WebView app serving media through interception hits, validated against Tauri's identical experience). New `android/…/FilesServer.java` serves the app's downloads over a genuine `http://127.0.0.1` socket on NanoHTTPD (already bundled for APK sources - no new dependency, no APK weight): all three Range forms with `long` math, byte-exact seeked answers, open-ended/suffix ranges capped at 3 MB so the media stack advances (the field-proven mitigation), bounded ranges answered exactly as asked (hls.js's fragments), plain GETs whole (a short 200 would mis-size the video). `downloadFileUrl` points there on Android, with LocalFiles' interception as fallback if the port is taken. 15 JVM tests drive the real server over real sockets; the Node hls.js harness plays a 1.09 GB giant-span file served by the compiled Java server end to end. |
| *(latest)* | **Manga: the app now reads manga, not only watches anime.** Sources from Mihon (Tachiyomi) manga extensions install beside the Aniyomi anime ones - the same Sources screen, the same repositories: an extension APK declaring the `tachiyomi.extension` feature (keiyoushi's repo, 1.7k+ extensions) is detected, trusted, loaded and listed with a "Manga" capability, its ids prefixed `apkm:`. The whole Mihon host-side source API was ported into `eu/kanade/tachiyomi/source/` (Source/CatalogueSource/HttpSource/ParsedHttpSource, SManga/SChapter/Page with every nested class real extension dexes reference - verified class-by-class against Manganato, MangaKakalot and Mangadex APKs), and a new `ApkMangaSourceAdapter` answers search/browse/details/chapters/pages in the app's own JSON shapes, with the manga filters, settings and image-header proxying their anime twins have. In the app: manga titles appear on the catalog and home page like any other (cards route by source kind), a manga title page lists chapters with read markers, in-progress page counts and per-chapter downloads (pause/resume/cancel with real page-count progress), and a full-screen reader (`/read/…`) offers continuous webtoon scroll and paged LTR/RTL modes with tap zones, preload, resume-where-you-left-off, next/previous chapter and reading settings that persist. Reading progress lives in three new tables (`read_progress`, `downloaded_chapters`, `cached_chapters`, migration `0023`), powers a "Continue reading" home row exactly like continue-watching, and chapter downloads land as numbered page files under the title's folder in Downloads and keep working offline (the reader serves them from disk when the source is unreachable). Files: the `eu/kanade/tachiyomi/source/**` port, `app/hibiki/apk/*` (store/registry/adapter/filters/prefs/plugin), desktop `apk-host` parity, `src/shared/types.ts`, `src/core/api/manga.ts` (new), `src/main/ipc/manga.ts` (new), `src/renderer/src/routes/manga.$sourceId.$mangaId.tsx` + `read.$sourceId.$mangaId.$chapterId.tsx` (new), plus catalog/home/downloads/root integration and en/ru/uk strings. |
| *(latest)* | **Downloaded movies of any size or segment shape now play.** A movie link that serves its entire file as *one* HLS segment (common for movie sources) produced a single-fragment playlist of the whole 1.6 GB file — hls.js must materialize a whole fragment in memory before its first frame, so playback stalled forever on the heap while a 134 MB episode still squeaked through. `playbackSpans` now splits any span larger than 32 MB (`MAX_FRAGMENT_BYTES`) into even pieces with byte-proportional durations, verified at real scale against a 1.53 GB ffmpeg-made file through real hls.js (fragments stream as ~32 MB pieces; unit tests cover tiling, 3.1 GB offsets past the 32-bit boundary, and duration conservation). The Android download writer's buffered path no longer funnels a segment through a heap `ByteArrayOutputStream` (fatal for a single-segment movie): the body spools to `<file>.part` and is appended only once fully arrived, preserving the all-or-nothing segment guarantee; cancelled downloads clean the spool up (`downloadFilesAndSpools`). Files changed: `src/renderer/src/lib/downloadSpans.ts`, `android/…/HibikiDownloadsPlugin.java`, `src/core/api/downloads.ts`, `downloadSpans.test.ts`. |

After merging a future update, run `npm run android:apk` and reinstall —
the LocalFiles fix lives in the Android shell (Java), which the in-app
updater does not replace on its own.

## Updating to the developer's next release

```sh
tools/update-from-upstream.sh              # newest stable release
tools/update-from-upstream.sh v3.5.0       # a specific release
tools/update-from-upstream.sh main         # the developer's latest code
tools/update-from-upstream.sh --rebase     # rebase instead of merge
```

The script fetches the developer's repository, shows the incoming commits and
warns when any of them touch files you changed, then merges the release into
`custom`. If you and the developer changed the same lines of the same file,
git stops and lists those files — resolve them (`git add <file>` then
`git commit`), or back out with `git merge --abort`. Afterwards:

```sh
npm install        # pick up new dependencies, if any
npm run build      # desktop build  (npm run android:apk for the Android app)
```

### Merge or rebase?

The default (merge) is the safest for a long-lived fork: a conflict you
resolve once stays resolved in later updates. `--rebase` keeps the history
linear but replays your commits on top of every new release, so the same
conflict can come back. Either way, git's `rerere` is enabled in this
repository — it remembers your conflict resolutions and re-applies them
automatically next time.

## Where things live in the code

| Path | What |
| --- | --- |
| `src/renderer/src` | the UI (React + Tailwind): pages, components, stores |
| `src/main` | desktop backend (Electron main process): db, downloads, sync |
| `src/core` | logic shared by desktop and Android: sources, updates, library |
| `src/shared` | the contract between UI and backend (IPC types, API URLs) |
| `src/platform` | platform glue (electron / android) |
| `android/` | the Android app shell (Capacitor, Java plugins) |

`npm run dev` runs the app from source while you edit — the fastest way to
see a change.

## The in-app updater (read this once)

hibiki checks GitHub for new releases of the **official** app and offers to
install them. On a machine running your custom build, accepting would replace
it with the official build — your changes would be gone from that install
(they of course stay safe in this repository). So: treat the in-app prompt as
a plain notification, and update with `tools/update-from-upstream.sh` instead
— or have the updater disabled or redirected as one of your custom changes.

## License note

hibiki is GPL-3.0. A private modified copy is entirely fine. If you ever give
your build to others, GPL-3.0 requires sharing its source as well — this
repository is exactly that.
