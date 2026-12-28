#!/usr/bin/env node
// One process tree, one run: boots Xvfb + the packaged-shape desktop app, drives onboarding,
// installs a real manga extension (keiyoushi -> MangaDex), then scans the CONTENT routes the
// sandbox could never reach before - the manga title page, the reader with real pages, and
// (when an anime source answers) the anime title + watch pages - with axe + a tiny-text probe,
// and captures screenshots for the visual pass.
// Usage: node scripts/live-content-scan.mjs   (prints one JSON report line per check)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 9333;
const SHOTS = "/tmp/render";
mkdirSync(SHOTS, { recursive: true });
const AXE = readFileSync(path.join(REPO, "node_modules/axe-core/axe.min.js"), "utf8");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: PORT, path: p }, (res) => {
  let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => (b ? resolve(JSON.parse(b)) : reject(new Error("empty"))));
}).on("error", reject));

async function main() {
  // 1. Xvfb + the app, as children of THIS process (they must not outlive it).
  const xvfb = spawn("Xvfb", [":99", "-screen", "0", "1440x900x24"], { stdio: "ignore" });
  await sleep(1200);
  const app = spawn(path.join(REPO, "node_modules/.bin/electron"), [".", `--remote-debugging-port=${PORT}`, "--no-sandbox"], {
    cwd: REPO, env: { ...process.env, DISPLAY: ":99" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const appLog = [];
  app.stdout.on("data", (d) => appLog.push(String(d)));
  app.stderr.on("data", (d) => appLog.push(String(d)));
  app.on("exit", (code, signal) => { console.log(JSON.stringify({ step: "app-exit", ok: false, detail: `code=${code} signal=${signal}; tail: ${appLog.join("").slice(-600)}` })); });
  const report = { steps: [] };
  const log = (step, ok, detail) => { report.steps.push({ step, ok, detail }); console.log(JSON.stringify({ step, ok, detail: String(detail).slice(0, 500) })); };
  const finish = async (code) => {
    try { app.kill("SIGTERM"); } catch { /* already gone */ }
    try { xvfb.kill("SIGTERM"); } catch { /* already gone */ }
    writeFileSync("/tmp/render/live-report.json", JSON.stringify(report, null, 2));
    await sleep(500);
    process.exit(code);
  };

  // 2. Wait for CDP.
  let page = null;
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await getJson("/json/list");
      page = targets.find((t) => t.type === "page");
      if (page) break;
    } catch { /* not up yet */ }
    await sleep(1000);
  }
  if (!page) { log("boot", false, "app never exposed a page target"); return finish(1); }
  log("boot", true, page.title);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  ws.on("close", () => console.log(JSON.stringify({ step: "cdp-closed", ok: false, detail: "the debug link went away - the app most likely exited" })));
  let seq = 0; const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    const v = r.result ?? {};
    if (v.exceptionDetails) throw new Error(v.exceptionDetails.exception?.description ?? v.exceptionDetails.text);
    return v.result?.value;
  };

  // 3. Onboarding: welcome's Next, then the sources step's Next (the last step).
  await sleep(6000);
  const clickLastButton = `(() => { const bs = [...document.querySelectorAll("button")]; if (!bs.length) return "none"; bs.at(-1).click(); return bs.at(-1).textContent; })()`;
  try { log("onboarding-1", true, await evaluate(clickLastButton)); } catch (e) { log("onboarding-1", false, e.message); }
  await sleep(1500);
  try { log("onboarding-2", true, await evaluate(clickLastButton)); } catch (e) { log("onboarding-2", false, e.message); }
  await sleep(3000);
  // A dumb click can open a modal on the page behind onboarding (the achievement popover did):
  // close anything open before the scans - findings must belong to the ROUTE, not a stuck dialog.
  await evaluate(`(() => {
    document.querySelector("[aria-modal='true'] button[aria-label='Close']")?.click();
    document.querySelector("[aria-modal='true'] button[aria-label='Закрыть']")?.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return true;
  })()`);
  await sleep(1200);
  const stuck = await evaluate(`document.querySelectorAll("[aria-modal='true']").length`);
  if (stuck > 0) log("modal-cleanup", false, `${stuck} modal(s) still open - scans may carry their findings`);
  else log("modal-cleanup", true, "none open");

  // 4. The seeded repositories (boot seeds them; a fresh profile needs a beat).
  let repos = [];
  for (let i = 0; i < 30; i++) {
    try { repos = await evaluate(`window.hibiki.sources.repositories.list()`, true); } catch { /* not ready */ }
    if (repos?.length >= 4) break;
    await sleep(2000);
  }
  log("repositories", true, repos?.join(" | "));

  // 5. Find a MangaDex extension across the seeded repos and install it.
  let mangaSource = null; let mangaId = null; let chapters = [];
  try {
    const entriesByRepo = await evaluate(`(async () => {
      const out = [];
      for (const url of window.__repos) {
        try { const r = await window.hibiki.sources.marketplace([url]); out.push({ url, ok: r[0].ok, count: (r[0].extensions ?? []).length }); }
        catch (e) { out.push({ url, ok: false, error: String(e) }); }
      }
      return out;
    })()`.replace("window.__repos", JSON.stringify(repos)), true);
    log("marketplace", true, JSON.stringify(entriesByRepo));

    const installed = await evaluate(`(async () => {
      const urls = ${JSON.stringify(repos)};
      for (const url of urls) {
        let entries = [];
        try { entries = ((await window.hibiki.sources.marketplace([url]))[0].extensions ?? []); } catch { continue; }
        const pick = entries.find((e) => /mangadex/i.test(e.name ?? "") || /mangadex/i.test(e.pkg ?? ""));
        if (pick) { await window.hibiki.sources.install(pick, url); return "installed:" + (pick.name ?? pick.pkg); }
      }
      return "no-mangadex-entry";
    })()`, true);
    log("install-mangadex", true, installed);
    await sleep(4000);

    const sources = await evaluate(`window.hibiki.sources.list()`, true);
    mangaSource = (sources ?? []).find((s) => /mangadex/i.test(s.name ?? "") && (s.capabilities ?? []).includes("MANGA")) ?? (sources ?? []).find((s) => (s.capabilities ?? []).includes("MANGA"));
    log("manga-source", true, mangaSource ? `${mangaSource.id} (${mangaSource.name})` : `none of ${sources?.length}`);
    if (mangaSource) {
      const titles = await evaluate(`window.hibiki.sources.search(${JSON.stringify(mangaSource.id)}, { query: "", limit: 6, offset: 0 })`, true);
      mangaId = titles?.[0]?.id;
      log("manga-search", true, titles?.length + " titles; first: " + (titles?.[0]?.englishName ?? titles?.[0]?.originalName));
      if (mangaId) {
        chapters = await evaluate(`window.hibiki.manga.chapters(${JSON.stringify(mangaSource.id)}, ${JSON.stringify(mangaId)})`, true);
        log("manga-chapters", true, chapters?.length + " chapters; first: " + (chapters?.[0]?.title ?? chapters?.[0]?.number));
      }
    }
  } catch (e) { log("manga-chain", false, e.message); }

  // 6. The scans, as a function so both routes share them.
  await evaluate(AXE);
  await send("Page.enable");
  const scan = async (name, hash, waitMs, waitExpr) => {
    // Findings must belong to the route, not to a dialog a previous step left open.
    await evaluate(`document.querySelector("[aria-modal='true'] button[aria-label='Close']")?.click()`);
    await sleep(400);
    // `hash` arrives with its params already encoded (the app's own Links encode each param the
    // same way - TanStack's interpolatePath runs encodeURIComponent on every param). A raw
    // unencoded id - MangaDex title ids contain "/" - would split into extra path segments
    // and the route 404s, so the scan would measure the Not Found page instead.
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await sleep(waitMs);
    if (waitExpr) {
      for (let i = 0; i < 20; i++) {
        try { if (await evaluate(waitExpr, true)) break; } catch { /* keep waiting */ }
        await sleep(1500);
      }
    }
    const violations = JSON.parse(await evaluate(`axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      resultTypes: ["violations"],
    }).then((r) => JSON.stringify(r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, selector: (v.nodes[0]?.target ?? []).join(" ").slice(0, 140) }))))`, true));
    const tiny = await evaluate(`(() => {
      const bad = [];
      for (const el of document.querySelectorAll("body *")) {
        const text = (el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) ? el.textContent.trim().slice(0, 40) : null;
        if (!text) continue;
        const cs = getComputedStyle(el);
        const size = parseFloat(cs.fontSize);
        if (size < 11) bad.push(size.toFixed(1) + "px: " + text);
      }
      return [...new Set(bad)].slice(0, 12);
    })()`);
    const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
    if (shot?.result?.data) writeFileSync(`${SHOTS}/${name}.jpg`, Buffer.from(shot.result.data, "base64"));
    log("scan:" + name, violations.length === 0 && tiny.length === 0, JSON.stringify({ axe: violations, tinyText: tiny }));
  };

  if (mangaSource && mangaId) {
    const sid = encodeURIComponent(mangaSource.id);
    const mid = encodeURIComponent(mangaId);
    await scan("manga-title", `#/manga/${sid}/${mid}`, 4000, null);
    if (chapters?.length) {
      await scan("reader", `#/read/${sid}/${mid}/${encodeURIComponent(chapters[0].id)}`, 6000,
        `!!document.querySelector("img") && [...document.querySelectorAll("img")].some((i) => i.complete && i.naturalWidth > 0)`);
    }
  }

  // 7. Anime: try the seeded anime repo; a source that answers gives the title + watch routes.
  try {
    const animeInstall = await evaluate(`(async () => {
      const urls = ${JSON.stringify(repos)};
      for (const url of urls) {
        let entries = [];
        try { entries = ((await window.hibiki.sources.marketplace([url]))[0].extensions ?? []); } catch { continue; }
        const pick = entries.find((e) => (e.capabilities ?? []).some((c) => c === "PLAYBACK")) ?? entries.find((e) => e.type === "source");
        if (!pick) continue;
        try { const s = await window.hibiki.sources.install(pick, url); return "installed:" + s.map((x) => x.name).join(","); } catch (e) { return "install-failed:" + String(e).slice(0, 120); }
      }
      return "no-entry";
    })()`, true);
    log("install-anime", true, animeInstall);
    await sleep(4000);
    const sources = await evaluate(`window.hibiki.sources.list()`, true);
    const animeSource = (sources ?? []).find((s) => (s.capabilities ?? []).includes("PLAYBACK") && !/mangadex/i.test(s.name ?? ""));
    if (animeSource) {
      const titles = await evaluate(`window.hibiki.sources.search(${JSON.stringify(animeSource.id)}, { query: "", limit: 5, offset: 0 })`, true);
      log("anime-search", true, titles?.length + " titles; first: " + (titles?.[0]?.englishName ?? titles?.[0]?.originalName));
      const animeId = titles?.[0]?.id;
      if (animeId) {
        await scan("anime-title", `#/anime/${encodeURIComponent(animeSource.id)}/${encodeURIComponent(animeId)}`, 5000, null);
        const groups = await evaluate(`window.hibiki.sources.playbackGroups(${JSON.stringify(animeSource.id)}, ${JSON.stringify(animeId)})`, true);
        const episode = groups?.[0]?.episodes?.[0];
        log("anime-episodes", true, groups?.length + " groups; first episode: " + (episode?.label ?? episode?.number ?? "none"));
        if (episode) {
          const aid = encodeURIComponent(animeSource.id);
          const eid = encodeURIComponent(animeId);
          await scan("watch", `#/watch/${aid}/${eid}/${encodeURIComponent(groups[0].id)}/${encodeURIComponent(episode.id)}`, 9000, null);
        }
      }
    } else {
      log("anime-source", false, "no PLAYBACK source available");
    }
  } catch (e) { log("anime-chain", false, e.message); }

  await finish(0);
}

main().catch((e) => { console.error(String(e)); process.exit(1); });
