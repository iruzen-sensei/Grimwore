// Dispatches REAL (trusted) mouse input into the app window over CDP - React's pointer
// handlers (the player's scrub bar) ignore synthetic dispatchEvent events, but answer the
// browser's own input pipeline. Usage:
//   node scripts/cdp-input.mjs <mouseMoved|mousePressed|mouseReleased> <x> <y> [clickCount]
import WebSocket from "ws";
import http from "node:http";

const [type, x, y, clickCount] = process.argv.slice(2);
const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
let wsUrl = null;
for (const target of targets) {
  // The main window is the only page with the app's API; a probe eval keeps it cheap.
  const probe = await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "typeof window.hibiki", returnByValue: true } })));
    ws.on("message", (data) => {
      const result = JSON.parse(data.toString());
      if (result.id !== 1) return;
      ws.close();
      resolve(result.result?.result?.value);
    });
  }).catch(() => "err");
  if (probe === "object") { wsUrl = target.webSocketDebuggerUrl; break; }
}
if (!wsUrl) { console.error("no main window"); process.exit(1); }

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => { ws.on("open", resolve); ws.on("error", reject); });
ws.send(JSON.stringify({
  id: 2,
  method: "Input.dispatchMouseEvent",
  params: { type, x: Number(x), y: Number(y), button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: clickCount ? Number(clickCount) : 1 },
}));
ws.on("message", (data) => {
  const result = JSON.parse(data.toString());
  if (result.id !== 2) return;
  ws.close();
  console.log(type, x, y, "->", result.error ? JSON.stringify(result.error) : "ok");
});
