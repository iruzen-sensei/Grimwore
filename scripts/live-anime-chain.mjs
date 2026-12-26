#!/usr/bin/env node
// The whole app-level chain as ONE in-page expression (no cross-call JSON parsing to break):
// repositories.list -> marketplace -> install -> search -> playbackGroups -> downloads.start,
// then progress polled separately. Over CDP on the launched app (port 9333).
import WebSocket from "ws";
import http from "node:http";
const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let b = ""; res.on("data", (c) => b += c); res.on("end", () => resolve(JSON.parse(b)));
}).on("error", reject));
const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
const probe = (wsUrl, expression) => new Promise((resolve, reject) => {
  const ws = new WebSocket(wsUrl);
  ws.on("error", reject);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } })));
  ws.on("message", (d) => { const r = JSON.parse(d.toString()); if (r.id !== 1) return; ws.close(); resolve(r.result?.result?.value); });
});
let target = null;
for (const t of targets) {
  try {
    const isApp = await probe(t.webSocketDebuggerUrl, "!!document.querySelector('[data-scroll-restoration-id=\\\"app-main\\\"], [data-onboarding-root], #__next') || document.body.innerText.length > 200");
    console.log("target:", t.url.slice(0, 60), "app:", isApp, "title:", t.title.slice(0, 30));
    if (isApp) { target = t; break; }
  } catch (e) { console.log("target probe failed:", e.message.slice(0, 60)); }
}
if (!target) target = targets[targets.length - 1];
console.log("using:", target.url.slice(0, 60));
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
const chain = `JSON.stringify((async () => {
  const s = window.hibiki.sources;
  const urls = await s.repositories.list();
  const rs = await s.marketplace([urls[0]]);
  const all = rs[0].index ?? rs[0].entries ?? [];
  const e = all.filter((x) => x.type === "source");
  if (!e.length) return { step: "marketplace-empty", urls, head: JSON.stringify(rs).slice(0, 300) };
  const pick = e.find((x) => (x.capabilities ?? []).length > 0) ?? e[0];
  const installed = await s.install(pick, urls[0]);
  const sid = installed[0].id;
  const res = await s.search(sid, { query: "", limit: 5, offset: 0 });
  if (!res.length) return { step: "search-empty", source: installed[0].name, sid };
  const groups = await s.playbackGroups(sid, res[0].id);
  const g = groups[0];
  const ep = g?.episodes?.[0];
  if (!ep) return { step: "no-episodes", source: installed[0].name, groups: groups.map((x) => (x.episodes ?? []).length) };
  await window.hibiki.downloads.start({ sourceId: sid, animeId: res[0].id, groupId: g.id, episodeId: ep.id, episodeNumber: ep.number ?? 1, animeTitle: "Live check", episodeLabel: String(ep.label ?? ep.number ?? 1) });
  const a = await window.hibiki.downloads.active();
  return { step: "download-started", source: installed[0].name, title: res[0].englishName ?? res[0].originalName, episodes: (g.episodes ?? []).length, active: a.map((x) => ({ p: Math.round(x.percent ?? 0), s: x.status })) };
})())`;
const raw = await new Promise((resolve, reject) => {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.on("error", reject);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: chain, awaitPromise: true, returnByValue: true } })));
  ws.on("message", (dd) => { const r = JSON.parse(dd.toString()); if (r.id !== 1) return; ws.close(); resolve(JSON.stringify(r)); });
});
console.log("RAW:", raw.slice(0, 600));
const result = await ev(chain);
console.log("chain:", JSON.stringify(result));
if (result?.step === "download-started") {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const active = await ev(`window.hibiki.downloads.active().then((a) => a.map((x) => Math.round(x.percent ?? 0) + "%" + (x.status ?? "")).join(","))`);
    const n = await ev(`window.hibiki.downloads.list().then((l) => l.length)`);
    console.log(`t+${(i + 1) * 3}s active=${active} list=${n}`);
    if ((active && !active.startsWith("0%")) || n > 0) { console.log("DOWNLOAD PIPELINE CONFIRMED"); break; }
    if (!active && i > 3) { console.log("no active download - check errors"); break; }
  }
}
