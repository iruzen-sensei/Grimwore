#!/usr/bin/env node
// Anime fetch + download, one step per eval, strings only (objects were vanishing over this
// CDP link). State is kept on window.__x between steps.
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
    if (r.result?.exceptionDetails) return reject(new Error(r.result.exceptionDetails.exception?.description ?? "page exception"));
    v?.subtype === "error" ? reject(new Error(v.description)) : resolve(v?.value);
  });
});
const log = (name, value) => console.log(name + ":", String(value).slice(0, 400));

log("step1 repositories", await ev(`(async () => { const u = await window.hibiki.sources.repositories.list(); window.__x = { urls: u }; return "urls=" + u.length + " first=" + (u[0] ?? "none"); })()`));
log("step2 marketplace", await ev(`(async () => { const rs = await window.hibiki.sources.marketplace([window.__x.urls[0]]); window.__x.entries = (rs[0].extensions ?? []); window.__x.repoOk = rs[0].ok; return "ok=" + rs[0].ok + " entries=" + window.__x.entries.length + " err=" + (rs[0].error ?? "none"); })()`));
log("step3 install", await ev(`(async () => { const e = window.__x.entries.filter((x) => x.type === "source"); const pick = e.find((x) => (x.capabilities ?? []).length > 0) ?? e[0]; if (!pick) return "NO SOURCE ENTRIES of " + window.__x.entries.length; window.__x.pick = pick; const s = await window.hibiki.sources.install(pick, window.__x.urls[0]); window.__x.sid = s[0].id; return "installed " + s.map((x) => x.name).join(","); })()`));
log("step4 search", await ev(`(async () => { const r = await window.hibiki.sources.search(window.__x.sid, { query: "", limit: 5, offset: 0 }); window.__x.titles = r; return "titles=" + r.length + " first=" + (r[0]?.englishName ?? r[0]?.originalName ?? r[0]?.title ?? "none"); })()`));
log("step5 episodes", await ev(`(async () => { const g = await window.hibiki.sources.playbackGroups(window.__x.sid, window.__x.titles[0].id); window.__x.groups = g; return "groups=" + g.length + " episodes0=" + ((g[0]?.episodes ?? []).length); })()`));
log("step6 download", await ev(`(async () => { const g = window.__x.groups[0]; const ep = g.episodes[0]; window.__x.ep = ep; await window.hibiki.downloads.start({ sourceId: window.__x.sid, animeId: window.__x.titles[0].id, groupId: g.id, episodeId: ep.id, episodeNumber: ep.number ?? 1, animeTitle: "Live check", episodeLabel: String(ep.label ?? ep.number ?? 1) }); return "started " + (ep.label ?? ep.number); })()`));
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const active = await ev(`window.hibiki.downloads.active().then((a) => a.length ? a.map((x) => Math.round(x.percent ?? 0) + "%" + (x.status ?? "")).join(",") : "none")`);
  const listN = await ev(`window.hibiki.downloads.list().then((l) => l.length)`);
  console.log(`t+${(i + 1) * 3}s active=${active} downloaded=${listN}`);
  if (listN > 0) { console.log("ANIME DOWNLOAD COMPLETE - file is in the downloads list"); break; }
  if (active !== "none" && !active.startsWith("0%")) { console.log("ANIME DOWNLOAD PROGRESSING: " + active + " - pipeline verified"); break; }
  if (active === "none" && i > 4) { console.log("no active download after 15s - it finished or failed"); break; }
}
