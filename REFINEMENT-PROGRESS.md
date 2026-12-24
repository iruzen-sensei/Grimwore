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
- [ ] **Android proxy support** - the app respects its own proxy on desktop only (network.ts's
      dispatcher); the Android WebView + apk host have none. Research: a per-app SOCKS/HTTP
      proxy for OkHttp + WebView is doable; that is the single biggest gap for "not trackable".
- [ ] **Optional metadata off-switch**: a setting to disable Stremio logo fetches and AniSkip
      (each is already graceful when unreachable) for users who want zero third-party calls.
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

### Robustness/perf: next
- [ ] Live-verify the part-17 player bits that were only compile-verified (speed slider,
      jump-back pill, quality limits) with a real stream.
- [ ] The reader: stress-test a 200-page chapter + the offline path after the 0024 migration.
- [ ] Chapter batch download UX: a queue indicator on the title screen (like episodes').

## Standing gates (every session)
tsc -b --noEmit; npm test (377); npm run test:main (501 + 3 JVM e2e skips on the sandbox -
CI runs them); CI green on android-apk + windows-installer; deliver the two builds to
/home/z/my-project/download/; AGENT-STATE.md gets its session note; this file gets updated.
