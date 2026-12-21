// Isolate what breaks <img> over a custom scheme in Electron 34: streaming
// Readable.toWeb vs a buffered Response, over the exact privileges the app uses.
// Run: node scripts/ram-optimization/scheme_img_test.cjs
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

const script = `
const { app, protocol, net, BrowserWindow } = require("electron");
const { registerSchemesAsPrivileged } = protocol;
const stream = require("node:stream");
const { createReadStream } = require("node:fs");
const { Readable } = stream;
const fspath = require("node:path");
registerSchemesAsPrivileged([
  { scheme: "hibiki-download", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: "t-buffer", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);
const FILE = process.env.TEST_PNG;
app.whenReady().then(async () => {
  const stat = await require("node:fs/promises").stat(FILE);
  protocol.handle("hibiki-download", async (request) => {
    // mirror the app handler: decode the opaque path, realpath it, stream it
    const u = new URL(request.url);
    const requested = decodeURIComponent(u.pathname.startsWith("/") ? u.pathname.slice(1) : u.pathname);
    if (requested !== process.env.TEST_PATH_DECODED) return new Response("mismatch " + requested, { status: 404 });
    const s = Readable.toWeb(createReadStream(requested));
    const st = await require("node:fs/promises").stat(requested);
    return new Response(s, { status: 200, headers: { "Content-Type": "image/png", "Content-Length": String(st.size), "Accept-Ranges": "bytes" } });
  });
  protocol.handle("t-buffer", async () => {
    const buf = await require("node:fs/promises").readFile(FILE);
    return new Response(buf, { status: 200, headers: { "Content-Type": "image/png" } });
  });
  const win = new BrowserWindow({ show: false });
  win.loadURL("about:blank?target=" + encodeURIComponent("hibiki-download://local/" + encodeURIComponent(process.env.TEST_PATH_DECODED))); win.webContents.once("did-finish-load", () => {});
  win.webContents.executeJavaScript(\`(async () => {
    const test = async (scheme) => {
      const img = new Image();
      const p = new Promise((res) => { img.onload = () => res("onload " + img.naturalWidth + "x" + img.naturalHeight); img.onerror = () => res("onerror"); });
      img.src = scheme + "://local/x";
      return await Promise.race([p, new Promise((r) => setTimeout(() => r("timeout"), 8000))]);
    };
    const stream = await test("t-stream");
    // the app's exact URL shape: encoded absolute path with spaces, "local" as host
    const encoded = new URLSearchParams(location.search).get("target");
    const img2 = new Image();
    const p2 = new Promise((res) => { img2.onload = () => res("onload " + img2.naturalWidth); img2.onerror = () => res("onerror"); });
    img2.src = encoded;
    const appShape = await Promise.race([p2, new Promise((r) => setTimeout(() => r("timeout"), 8000))]);
    const streamFetch = await (await fetch("hibiki-download://local/x")).arrayBuffer().then((b) => "fetch " + b.byteLength).catch((e) => "fetchERR " + e.message);
    return JSON.stringify({ stream, appShape, streamFetch });
  })()\`, true).then((r) => { console.log("DONE " + r); app.exit(0); }).catch((e) => { console.log("EXECERR " + e.message); app.exit(1); });
});
`;

const tmp = path.join("/tmp", "scheme-test-entry.cjs");
fs.writeFileSync(tmp, script);
const png = "/tmp/hibiki-home-baseline/.config/hibiki-desktop/downloads/m1/Chapter 1/0001.png";
const pngB = "/tmp/e3458/electron"; // the exact Electron the packaged app runs (34.5.8)
const child = spawn(pngB, [tmp, "--no-sandbox"], { env: { ...process.env, TEST_PNG: png, TEST_PATH_DECODED: png, DISPLAY: process.env.DISPLAY ?? ":95" }, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", (c) => (out += c));
child.stderr.on("data", (c) => (out += c));
child.on("exit", (code) => { console.log(out.trim() || `no output (exit ${code})`); });
setTimeout(() => { child.kill("SIGKILL"); }, 25000);
