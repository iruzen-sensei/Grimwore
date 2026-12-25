// Drives a REAL (trusted) mouse press-drag-release at viewport coordinates through CDP's
// Input domain, for testing interactions that demand genuine pointer ids (pointer capture,
// focus, hover). Synthetic dispatchEvent pointer events fail exactly there - setPointerCapture
// throws on a pointer id that never existed.
// Usage: node scripts/cdp-drag.mjs <x1> <y1> <x2> <y2> [steps]
import WebSocket from "ws";
import http from "node:http";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const [x1, y1, x2, y2, stepsArg] = process.argv.slice(2).map(Number);
const steps = stepsArg && stepsArg > 0 ? stepsArg : 12;

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");
let lastError = "no target";
for (const target of targets) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const send = (id, method, params) => ws.send(JSON.stringify({ id, method, params }));
  await new Promise((resolve, reject) => { ws.on("error", reject); ws.on("open", resolve); });
  try {
    let id = 0;
    const reply = () => new Promise((resolve) => {
      const onMessage = (data) => {
        const parsed = JSON.parse(data.toString());
        if (parsed.id !== undefined) { ws.removeEventListener("message", onMessage); resolve(parsed); }
      };
      ws.on("message", onMessage);
    });
    // A move first: over a player, controls that timed out are pointer-events-none until a
    // mousemove wakes them - dragging straight at where the bar was hits nothing.
    send(++id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1, button: "none", buttons: 0 });
    await reply();
    await new Promise((r) => setTimeout(r, 600));
    send(++id, "Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", clickCount: 1 });
    await reply();
    for (let i = 1; i <= steps; i++) {
      send(++id, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: x1 + ((x2 - x1) * i) / steps,
        y: y1 + ((y2 - y1) * i) / steps,
        button: "left",
        buttons: 1,
      });
      await reply();
      await new Promise((r) => setTimeout(r, 16));
    }
    send(++id, "Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", clickCount: 1 });
    await reply();
    ws.close();
    console.log("dragged");
    process.exit(0);
  } catch (error) {
    lastError = error.message;
  }
}
console.error("failed:", lastError);
process.exit(1);
