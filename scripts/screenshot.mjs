// One screenshot from the running app (CDP Page.captureScreenshot), saved to /tmp/render.
import fs from "node:fs";
import http from "node:http";
import WebSocket from "ws";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (c) => body += c);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const [file] = process.argv.slice(2);
const page = (await get("http://127.0.0.1:9333/json")).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id === 1) {
    fs.mkdirSync("/tmp/render", { recursive: true });
    fs.writeFileSync(`/tmp/render/${file}`, Buffer.from(m.result.data, "base64"));
    console.log(`/tmp/render/${file} written`);
    ws.close();
    process.exit(0);
  }
});
ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "jpeg", quality: 70 } }));
setTimeout(() => { console.error("timeout"); process.exit(1); }, 15000);
