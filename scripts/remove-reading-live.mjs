// One-shot: removes the read manga from the history page's Reading section (over CDP on the
// running app) and reports whether the card and the progress rows both went away.
import WebSocket from "ws";
import http from "node:http";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
const evalOn = (wsUrl, expression) => new Promise((resolve, reject) => {
  const ws = new WebSocket(wsUrl);
  ws.on("error", reject);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })));
  ws.on("message", (data) => {
    const result = JSON.parse(data.toString());
    if (result.id !== 1) return;
    ws.close();
    const value = result.result?.result;
    if (value?.type === "object" && value.subtype === "error") reject(new Error(value.description));
    else resolve(value?.value);
  });
});
let mainWs = null;
for (const target of targets) {
  try {
    if ((await evalOn(target.webSocketDebuggerUrl, "typeof window.hibiki")) === "object") { mainWs = target.webSocketDebuggerUrl; break; }
  } catch { /* next */ }
}
const answer = await evalOn(mainWs, `(async () => {
  const secs = [...document.querySelectorAll("section")].filter((s) => (s.querySelector("h2")?.textContent || "").includes("Continue reading"));
  const sec = secs.find((s) => s.querySelector('button[aria-label="Remove from history"]'));
  if (!sec) return JSON.stringify({ sectionWithRemove: false, sections: secs.length });
  const cardTexts = [...sec.querySelectorAll("a p")].map((p) => p.textContent.trim());
  sec.querySelector('button[aria-label="Remove from history"]').click();
  await new Promise((r) => setTimeout(r, 1400));
  const stillThere = [...document.querySelectorAll("section")].some((s) => s.querySelector('button[aria-label="Remove from history"]'));
  const progress = await window.hibiki.manga.progress("apkm:9124545289113350724", "/manga/ec7ef27677/radio-outbreak");
  return JSON.stringify({ cardTexts, removedFromUi: !stillThere, progressRowsLeft: progress.length });
})()`);
console.log(answer);
