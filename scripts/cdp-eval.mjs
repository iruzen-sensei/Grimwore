// Drives the running electron app's main window over CDP directly (agent-browser's tab handling
// loses the main window once the app opens player windows of its own). Usage:
//   node scripts/cdp-eval.mjs '<js expression>'
import WebSocket from "ws";
import http from "node:http";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
const expression = process.argv[2];
const withAwait = /^\s*(await |window\.hibiki)/.test(expression) ? `(async () => ${expression})()` : expression;

// The main window is the index.html target whose context exposes window.hibiki.
const evalOn = (wsUrl) => new Promise((resolve, reject) => {
  const ws = new WebSocket(wsUrl);
  ws.on("error", reject);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: withAwait, awaitPromise: true, returnByValue: true } })));
  ws.on("message", (data) => {
    const result = JSON.parse(data.toString());
    if (result.id !== 1) return;
    ws.close();
    const value = result.result?.result;
    if (value?.type === "object" && value.subtype === "error") reject(new Error(value.description));
    else resolve(value?.value);
  });
});

let lastError;
for (const target of targets) {
  try {
    const probe = await evalOn(target.webSocketDebuggerUrl);
    // Both windows load index.html; only the main one answers with the API.
    if (probe && typeof probe === "object" && "downloads" in probe === false && expression !== "window.hibiki && Object.keys(window.hibiki.downloads || {}).length") continue;
  } catch (error) {
    lastError = error;
    continue;
  }
}
// The loop above only probes; run the real expression on every target and keep the first
// answer that isn't undefined.
for (const target of targets) {
  try {
    const answer = await evalOn(target.webSocketDebuggerUrl);
    if (answer !== undefined) {
      console.log(typeof answer === "string" ? answer : JSON.stringify(answer));
      process.exit(0);
    }
  } catch (error) {
    lastError = error;
  }
}
console.error("no target answered:", lastError?.message ?? "none");
process.exit(1);
