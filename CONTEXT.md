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
