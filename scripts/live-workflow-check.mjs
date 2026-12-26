#!/usr/bin/env node
// Live-verifies the workflow end-to-end over CDP on a freshly launched app:
//   1. sources fetch (anime, the JS kind - search -> getById -> episodes)
//   2. a real download started through the app's own bridge, progress observed
//   3. the sources page's new Pagination, present when a repository has >24 available cards
// Everything runs through window.hibiki (the preload bridge) - the same calls the UI makes.
import WebSocket from "ws";
import http from "node:http";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
function evalOn(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })));
    ws.on("message", (data) => {
      const result = JSON.parse(data.toString());
      if (result.id !== 1) return;
      ws.close();
      const value = result.result?.result;
      if (value?.subtype === "error") reject(new Error(value.description));
      else resolve(value?.value);
    });
  });
}
let mainWs = null;
for (const target of targets) {
  try {
    if (await evalOn(target.webSocketDebuggerUrl, "typeof window.hibiki") === "object") { mainWs = target.webSocketDebuggerUrl; break; }
  } catch { /* not this one */ }
}
if (!mainWs) { console.error("no app window found"); process.exit(1); }
const ev = (expression) => evalOn(mainWs, expression);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};
const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = "ERROR: " + String(e.message).split("\n")[0]; } };

// 1. Wait for the app to finish onboarding auto-skip (sources install on a fresh profile).
await step("boot", async () => {
  for (let i = 0; i < 90; i++) {
    const state = await ev(`document.querySelector('[data-scroll-restoration-id="app-main"]') ? 'app' : (document.body.innerText.includes(' Hibiki') || document.querySelector('input') ? 'onboarding' : 'starting')`);
    if (state === "app") return "app shown";
    await sleep(1000);
  }
  return "STILL ON ONBOARDING after 90s";
});

await step("sources-bridge-keys", () => ev(`Object.keys(window.hibiki.sources).join(",")`));
await step("installed-sources", async () => {
  const list = await ev(`(async () => (await window.hibiki.sources.list()).map((x) => x.id + " " + (x.name ?? x.title)).join(" | "))()`);
  if (list) return list;
  // Fresh profile, nothing seeded: install an anime source from the default repository the
  // same way the sources page does - the marketplace fetch, the pick, the install.
  return ev(`(async () => {
    const s = window.hibiki.sources;
    const urls = (await s.repositories()).map((x) => typeof x === "string" ? x : x.url);
    const url = urls[0];
    const results = await s.marketplace([url]);
    const repo = results.find((r) => Array.isArray(r.index ?? r.entries) && (r.index ?? r.entries).length > 0);
    if (!repo) return "marketplace empty: " + JSON.stringify(results).slice(0, 200);
    const entries = repo.index ?? repo.entries;
    const entry = entries.find((e) => e.type === "source" && (e.capabilities ?? []).length > 0) ?? entries[0];
    const sources = await s.install(entry, url);
    return "installed from " + url + ": " + sources.map((x) => x.id + " " + x.name).join(", ");
  })()`);
});

// 2. Anime fetch: search popular on the first anime source, then getById + episodes.
await step("anime-search", async () => {
  const r = await ev(`(async () => {
    const s = window.hibiki.sources;
    const srcs = await s.list();
    const kinds = s.capabilities ? srcs : srcs;
    const first = srcs[0];
    if (!first) return "NO SOURCES INSTALLED";
    window.__sid = first.id;
    const res = await s.search(first.id, { query: "", limit: 5, offset: 0 });
    window.__tid = res[0]?.id;
    return first.id + " -> " + res.length + " titles, first: " + (res[0]?.englishName ?? res[0]?.originalName ?? res[0]?.title);
  })()`);
  return r;
});
await step("anime-detail-episodes", () => ev(`(async () => {
  const s = window.hibiki.sources;
  const detail = await s.getById(window.__sid, window.__tid);
  const episodes = await (s.episodes ? s.episodes(window.__sid, window.__tid) : Promise.resolve([]));
  window.__ep = episodes[0];
  return (detail.englishName ?? detail.originalName ?? "?") + " | episodes: " + episodes.length + (episodes[0] ? " | first: " + (episodes[0].label ?? episodes[0].number) : "");
})()`));

// 3. A real download through the bridge: start, watch progress climb.
await step("download-start", () => ev(`(async () => {
  const d = window.hibiki.downloads;
  const ep = window.__ep;
  if (!ep) return "no episode to download";
  await d.start({ sourceId: window.__sid, animeId: window.__tid, groupId: ep.groupId ?? "g1", episodeId: ep.id, episodeNumber: ep.number ?? 1, animeTitle: "Live test", episodeLabel: String(ep.label ?? ep.number ?? 1) });
  return "start accepted";
})()`));
await step("download-progress", async () => {
  let last = "no progress event";
  for (let i = 0; i < 30; i++) {
    last = await ev(`(async () => { const a = await window.hibiki.downloads.active(); return a.length ? a.map((x) => Math.round((x.percent ?? 0)) + "% " + (x.status ?? "")).join(",") : "active: none"; })()`);
    if (/%|done/.test(last) && !/0%/.test(last)) return last;
    if (last === "active: none") return "download finished or never started: " + last;
    await sleep(3000);
  }
  return "watched 90s, last: " + last;
});

// 4. The sources page's Pagination: navigate and look for the nav with page numbers.
await step("sources-pagination", () => ev(`(async () => {
  const a = document.querySelector('a[href="/sources"]');
  if (!a) return "no sources link found";
  a.click();
  await new Promise((r) => setTimeout(r, 2500));
  const nav = document.querySelector('nav[aria-label]');
  const pages = [...document.querySelectorAll('nav[aria-label] button')].map((b) => b.textContent.trim()).filter((t) => /^\\d+$/.test(t)).slice(0, 6).join(",");
  return nav ? "pagination present, pages: " + pages : "no pagination (repository has under 24 available, or page still loading)";
})()`));

console.log(JSON.stringify(out, null, 1));
