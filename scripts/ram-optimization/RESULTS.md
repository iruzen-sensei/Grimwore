# RAM optimization — measured results

Per the guide's rules: measure first, one change at a time, before/after each change.
All numbers: the **packaged app** (`electron-builder --dir`, Electron 34.5.8) on Linux
under Xvfb, PSS per process from `/proc/<pid>/smaps_rollup` summed over the app's
process tree (the honest equivalent of Windows' "Private Working Set" across all
processes — Electron/Chromium memory is split across main/renderer/gpu/utility).

Scenario: a real 50-page downloaded chapter (1600×2400 PNG pages, ~11.5 MB decoded
each — webtoon-shaped), opened through the real UI (hash route), scrolled through
completely, then idle. Reproducible via `run_session.cjs <label> <outdir>`.

| Stage                  | Before (CSP-fixed) | After fix #1 | Δ        |
|------------------------|--------------------|--------------|----------|
| boot                   | 381 MB             | 377 MB       | —        |
| idle 30s               | 381 MB             | 378 MB       | —        |
| **chapter opened**     | **959 MB**         | **422 MB**   | **−537 MB (−56%)** |
| scrolled through all 50| 414 MB             | 405 MB       | −9 MB    |
| idle after reading     | 414 MB             | 405 MB       | −9 MB    |
| renderer peak (open)   | 666 MB             | 154 MB       | −512 MB  |

The "800+ MB" report is the *chapter opened* row before the fix.

## What was changed, one commit each

1. **CSP: `hibiki-download:` was missing from `img-src`** (found by the baseline
   measurement, fixed before any RAM work could be measured — every `<img>` of a
   downloaded chapter was silently blocked; `fetch()` of the same URL worked, so
   nothing looked wrong). `cspSchemes.test.ts` now holds every custom scheme against
   every CSP directive it serves. Commit `afa5a09`.
2. **Webtoon reader pages load in a window, not the whole chapter** (commit `62dff1b`):
   the page being read, one behind, three ahead (`pageInLoadingWindow`, unit-tested).
   Pages outside the window keep their wrapper — placeholders reserve their height from
   the first decoded page's aspect ratio, so the scroll geometry is stable at full
   chapter height — but drop the decoded bitmap. Measured: 50-page chapter open
   959 → 422 MB total, full scroll 414 → 405 MB, ~5 pages in memory while reading
   instead of all 50.

## What was measured and deliberately NOT changed

- **Boot/idle (377–381 MB)** — Electron main ~184 MB + renderer ~98 MB + gpu ~43 MB +
  zygote/utility ~55 MB. That is Chromium's floor for an app of this shape; the guide's
  own tip #1 says 200–400 MB is a realistic target and this is inside it.
- **`minifyEnabled false` on Android** — documented reason: APK sources link against
  the host's classes by name at run time; R8 would rename/strip them without keep
  rules for the whole extension API (android/app/build.gradle). Not a memory item
  regardless — it affects APK size, not RAM.
- **React-query cache** — already bounded per-query (catalog/search `gcTime: 15 min`,
  reader `staleTime: 5 min`), and the default 5-minute eviction covers everything
  else. The measured big-ticket item was image bitmaps, not JSON.
- **PagedView preload (±2/+3 pages)** — small (~60 MB worst case) and directly
  responsible for page-turn snappiness; the guide's tip #7 says keep a small preload
  window. Left as is.
- **Posters** — already density-capped srcset + near-viewport gating
  (`PosterImage`/`useNearViewport`); measured behavior on home/catalog was fine.

## Skipped items from the guide, and why

- **Tauri/Flutter/Compose shell swap** — guide rule 4: only if profiling blames the
  shell. It doesn't: the shell's floor is ~377 MB and the fixable 500+ MB was image
  handling, now fixed.
- **libvips/sharp decoding** — the reader is a browser `<img>`; Chromium already
  decodes at display size for scaled images (the webtoon column is `max-w-3xl`, so a
  1600px page is downscaled by the compositor) — the bitmap lives in Chromium's own
  cache, which the window now bounds.
- **RGB_565 / subsampling views** — Android-specific widget APIs; this app's reader
  is the same web view on Android (Capacitor), inheriting the window fix.
- **media_kit/libmpv switch, hls.js buffer caps** — video playback already uses the
  native `<video>` element with hardware decode; no JS/WASM decoder in the path.
- **AI/model memory** — no local model exists (cloud-only by design), nothing to trim.
- **LeakCanary / Android Studio profiler runs** — no Android device or emulator in
  this sandbox (no KVM); Android inherits the renderer-side fixes, but on-device PSS
  numbers need a real device and are left to a future session.

## Honest limits

- Linux headless measurements, not a Windows desktop or a phone: Chromium's memory
  behavior is the same engine, but absolute numbers shift a little per platform.
- The scripted session reads one chapter end-to-end; a person reading 10 chapters
  back-to-back keeps the same per-chapter window (the window resets per chapter
  component remount), which the guide's "repeat 3×" check covers by design.
