#!/usr/bin/env node
// One-pass app-level probe: marketplace -> install an anime source -> search -> episodes ->
// start a download -> watch progress. Runs over CDP on the launched app (port 9333), whatever
// screen it is on - window.hibiki is global.
import WebSocket from "ws";
import http from "node:http";
const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let b = ""; res.on("data", (c) => b += c); res.on("end", () => resolve(JSON.parse(b)));
}).on("error", reject));
const target = (await get("http://127.0.0.1:9333/json")).find((t) => t.type === "page");
const ev = (expression) => new Promise((resolve, reject) => {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.on("error", reject);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })));
  ws.on("message", (d) => {
    const r = JSON.parse(d.toString());
    if (r.id !== 1) return;
    ws.close();
    const v = r.result?.result;
    v?.subtype === "error" ? reject(new Error(v.description)) : resolve(v?.value);
  });
});
const log = (...a) => console.log(...a);
const repos = await ev(`window.hibiki.sources.repositories.list().then((r) => JSON.stringify(r.map((x) => typeof x === "string" ? x : x.url ?? x)))`);
log("repositories:", repos);
const urls = JSON.parse(repos);
const url = urls[0];
const results = await ev(`window.hibiki.sources.marketplace(${JSON.stringify([url])}).then((rs) => JSON.stringify(rs.map((r) => ({ ok: r.ok, url: r.url, n: (r.index ?? r.entries ?? []).length, err: r.error ?? null }))))`);
log("marketplace:", results);
const entries = await ev(`window.hibiki.sources.marketplace(${JSON.stringify([url])}).then((rs) => { const e = rs[0].index ?? rs[0].entries ?? []; return JSON.stringify(e.slice(0, 40).map((x) => ({ id: x.id, name: x.name, type: x.type, caps: x.capabilities }))); })`);
log("entries:", entries);
const picked = JSON.parse(entries).find((e) => e.type === "source" && e.caps?.length > 0);
if (!picked) { log("no source entry to install"); process.exit(0); }
log("installing:", picked.name);
const installed = await ev(`window.hibiki.sources.install(${JSON.stringify(picked)}, ${JSON.stringify(url)}).then((ss) => JSON.stringify(ss.map((x) => x.id)))`);
log("installed:", installed);
const sid = JSON.parse(installed)[0];
const search = await ev(`window.hibiki.sources.search(${JSON.stringify(sid)}, { query: "", limit: 5, offset: 0 }).then((r) => JSON.stringify(r.slice(0, 3).map((t) => ({ id: t.id, name: t.englishName ?? t.originalName ?? t.title }))))`);
log("search:", search);
const title = JSON.parse(search)[0];
if (!title) { log("search returned nothing (source site blocked from this IP?)"); process.exit(0); }
const detail = await ev(`window.hibiki.sources.getById(${JSON.stringify(sid)}, ${JSON.stringify(title.id)}).then((d) => JSON.stringify({ name: d.englishName ?? d.originalName })) )`);
log("detail:", detail);
const eps = await ev(`window.hibiki.sources.playbackGroups(${JSON.stringify(sid)}, ${JSON.stringify(title.id)}).then((g) => JSON.stringify(g.map((x) => ({ id: x.id, episodes: (x.episodes ?? []).slice(0, 2).map((e) => ({ id: e.id, number: e.number, label: e.label })) }))))`).catch((e) => "ERR " + e.message);
log("groups:", String(eps).slice(0, 300));
const groups = typeof eps === "string" ? [] : [];
let group = [];
try { group = JSON.parse(eps)[0]; } catch {}
if (!group?.episodes?.length) { log("no episodes to download"); process.exit(0); }
const ep = group.episodes[0];
await ev(`window.hibiki.downloads.start({ sourceId: ${JSON.stringify(sid)}, animeId: ${JSON.stringify(title.id)}, groupId: ${JSON.stringify(group.id)}, episodeId: ${JSON.stringify(ep.id)}, episodeNumber: ${ep.number ?? 1}, animeTitle: "Live check", episodeLabel: ${JSON.stringify(String(ep.label ?? ep.number ?? 1))} })`);
log("download started, watching 120s…");
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const active = await ev(`window.hibiki.downloads.active().then((a) => JSON.stringify(a.map((x) => ({ p: Math.round(x.percent ?? 0), s: x.status }))))`);
  const done = await ev(`window.hibiki.downloads.list().then((l) => l.length)`);
  log(`t+${(i + 1) * 3}s active=${active} downloadedList=${done}`);
  const a = JSON.parse(active);
  if (a.length === 0 && done > 0) { log("DOWNLOAD COMPLETE (in the downloaded list)"); break; }
  if (a.length === 0 && i > 5) { log("no active download and not in list - failed?"); break; }
  if (a[0]?.p > 25) { log("progress confirmed at " + a[0].p + "% - download pipeline verified"); break; }
}
