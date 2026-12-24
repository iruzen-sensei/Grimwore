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
- [ ] UA freshness: COMMON_USER_AGENT (http.ts) and GITHUB_USER_AGENT (updates.ts) should be
      bumped with each Electron upgrade; both reference this file. Add a check to the upgrade
      checklist.
- [ ] browserFetchHost sends the Electron window UA (Cloudflare binds the clearance to it).
      Consider a session-wide browser UA set at startup - must keep the clearance binding intact.
- [ ] Verify hls.js/dash.js segment requests carry no Referer beyond what the source needs.

### Security: done
- [x] Extension APKs run in a jailed host process (apk-host), no main-process code.
- [x] Update downloads: trusted-host allowlist + file-name check + checksum (updates.ts).
- [x] contextIsolation, no nodeIntegration in the main window.

### Security: next
- [ ] Audit every IPC surface in main/ipc for input validation holes (each handler's params).
- [ ] The hibiki-download:// and hibiki-apk-image:// protocol handlers: re-read for path
      traversal / SSRF (host allowlists, id parsing). The 502 error path was live-tested; the
      rest deserves a focused pass.
- [ ] Extension .js payloads: confirm no Node APIs leak to them (they run in a sandboxed vm?).

### Robustness/perf: done
- [x] Resumable episode downloads (part 19): errors keep their progress, retries resume, an
      on-disk journal survives kills and auto-resumes mid-flight ones at startup.

### Robustness/perf: next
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
