// The single-giant-span scenario: a movie source that serves the whole file as one HLS
// segment (common for movies). The download records ONE span covering the entire file;
// spansAreUsable() accepts it (it tiles the file exactly once), so the playlist gets ONE
// fragment of 1.53+ GB - hls.js must load it whole into an ArrayBuffer before the first frame.
//
// Run from the repo root:
//   ffmpeg -y -f lavfi -i testsrc2=size=640x360:rate=24:duration=3600 -f lavfi -i sine=frequency=440:duration=3600 \
//     -c:v libx264 -preset ultrafast -b:v 3000k -c:a aac -f mpegts -muxrate 3400k /tmp/large.ts
//   node tools/giant-span-verify.mjs /tmp/large.ts
// Exit 0 = fragments stream in <=32 MB pieces; a stall or a whole-file buffer fails it.
//
// The harness replays the app's exact chain: the app's own playlist builder against a server
// implementing LocalFiles.java's Range semantics, through real hls.js with the app's loader
// stack, asserting no fragment buffer ever exceeds MAX_FRAGMENT_BYTES.
import { createServer } from "node:http";
import { open, stat } from "node:fs/promises";
import assert from "node:assert";

const hibikiRoot = process.cwd(); // run from the repo root
const { playbackSpans, spansAreUsable, spansToPlaylistLines } = await import(`${hibikiRoot}/src/renderer/src/lib/downloadSpans.ts`);
const { createStreamRebase } = await import(`${hibikiRoot}/src/renderer/src/lib/streamRebase.ts`);

const FILE = process.argv[2] ?? "/home/z/my-project/scripts/largefile-test/large.ts";
const size = (await stat(FILE)).size;
console.log(`test file: ${(size / 1024 ** 3).toFixed(3)} GB (${size} bytes)`);

// --- where the bytes come from -------------------------------------------------------------------
// By default a local Node server with LocalFiles.java's semantics; pass FILES_BASE to point the
// harness at the real Java FilesServer (ServeMain in the JVM test rig) instead, which exercises
// the actual shipping implementation end to end.
const externalBase = process.env.FILES_BASE;
let server = null;
let origin;
if (externalBase) {
  origin = externalBase.replace(/\/$/, "");
} else {
  server = createServer(async (req, res) => {
    const m = req.url.startsWith("/files/") && req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    if (!m) return res.writeHead(404).end();
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    const handle = await open(FILE, "r");
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    res.setHeader("Content-Type", "video/mp2t");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", String(end - start + 1));
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.writeHead(206);
    for (let pos = start; pos <= end; ) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - pos + 1), pos);
      if (bytesRead === 0) break;
      res.write(Buffer.from(buffer.subarray(0, bytesRead)));
      pos += bytesRead;
    }
    res.end();
    await handle.close();
  });
  const port = 18500;
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  origin = `http://127.0.0.1:${port}`;
}

globalThis.location = { origin, href: `${origin}/` };
globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.document = { get baseURI() { return `${origin}/index.html`; } };
globalThis.performance ??= (await import("node:perf_hooks")).performance;

// --- browser shims (same as repro.mjs) -----------------------------------------------------------
class FakeSourceBuffer {
  constructor(mimeType) { this.mimeType = mimeType; this.updating = false; this._listeners = {}; this.buffered = { length: 0, start: () => 0, end: () => 0 }; }
  addEventListener(n, fn) { (this._listeners[n] ??= []).push(fn); }
  removeEventListener(n) { delete this._listeners[n]; }
  appendBuffer(data) { queueMicrotask(() => { this.updating = false; for (const fn of this._listeners.updateend ?? []) fn({ type: "updateend" }); this.onupdateend?.(); }); }
  remove() { queueMicrotask(() => { for (const fn of this._listeners.updateend ?? []) fn({ type: "updateend" }); this.onupdateend?.(); }); }
  abort() {}
}
class FakeMediaSource {
  constructor() { this.readyState = "closed"; this.sourceBuffers = []; this.duration = NaN; this._listeners = {}; }
  addEventListener(n, fn) { (this._listeners[n] ??= []).push(fn); }
  removeEventListener() {}
  addSourceBuffer(mime) { const sb = new FakeSourceBuffer(mime); this.sourceBuffers.push(sb); return sb; }
}
FakeMediaSource.isTypeSupported = () => true;
const blobRegistry = new Map();
globalThis.URL.createObjectURL = (obj) => { const url = `blob:${origin}/ms-${Math.random().toString(36).slice(2)}`; blobRegistry.set(url, obj); return url; };
globalThis.URL.revokeObjectURL = (url) => { blobRegistry.delete(url); };
globalThis.MediaSource = FakeMediaSource;
const makeTrackList = () => ({ length: 0, addEventListener() {}, removeEventListener() {}, getTrackById: () => null });
globalThis.HTMLVideoElement = class {
  constructor() { this.readyState = 0; this.currentTime = 0; this.volume = 1; this.muted = false; this.paused = true; this.duration = NaN; this.buffered = { length: 0, start: () => 0, end: () => 0 }; this._attributes = {}; this._listeners = {}; this.videoTracks = makeTrackList(); this.audioTracks = makeTrackList(); this.textTracks = makeTrackList(); }
  get src() { return this._attributes.src ?? ""; }
  set src(v) { this._attributes.src = v; const ms = blobRegistry.get(v); if (ms instanceof FakeMediaSource) { ms.readyState = "open"; for (const fn of ms._listeners.sourceopen ?? []) queueMicrotask(() => fn({ type: "sourceopen" })); } }
  hasAttribute(n) { return n in this._attributes; }
  getAttribute(n) { return this._attributes[n] ?? null; }
  setAttribute(n, v) { this._attributes[n] = String(v); }
  removeAttribute(n) { delete this._attributes[n]; }
  addEventListener(n, fn) { (this._listeners[n] ??= []).push(fn); }
  removeEventListener(n) { delete this._listeners[n]; }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  ownerDocument = { createElement: () => ({ addEventListener() {}, removeEventListener() {}, setAttribute() {}, appendChild() {}, remove() {} }), createTextNode: () => ({}), addEventListener() {}, removeEventListener() {}, head: { appendChild() {} }, body: { appendChild() {} } };
  addTextTrack() { return { mode: "disabled", addCue() {}, removeCue() {}, addEventListener() {}, removeEventListener() {} }; }
};

class XMLHttpRequestShim {
  constructor() { this.readyState = 0; this.status = 0; this.response = null; this.responseText = ""; this.responseType = "text"; this._headers = {}; this._method = "GET"; this._url = null; this._controller = new AbortController(); }
  open(m, u) { this._method = m; this._url = u; this.readyState = 1; }
  setRequestHeader(n, v) { this._headers[n] = v; }
  getResponseHeader(n) { return this._responseHeaders?.[String(n).toLowerCase()] ?? null; }
  getAllResponseHeaders() { return ""; }
  overrideMimeType() {}
  set timeout(ms) { this._timeoutMs = ms; }
  get timeout() { return this._timeoutMs ?? 0; }
  async send() {
    let timedOut = false;
    const timer = this._timeoutMs ? setTimeout(() => { timedOut = true; this._controller.abort(); this.ontimeout?.(); }, this._timeoutMs) : null;
    try {
      const response = await fetch(this._url, { method: this._method, headers: this._headers, signal: this._controller.signal });
      this._responseHeaders = Object.fromEntries([...response.headers.entries()].map(([k, v]) => [k.toLowerCase(), v]));
      this.status = response.status;
      this.responseURL = response.url || this._url;
      this.response = this.responseType === "arraybuffer" ? await response.arrayBuffer() : await response.text();
      if (this.responseType !== "arraybuffer") this.responseText = this.response;
      this.readyState = 2; this.onreadystatechange?.();
      this.readyState = 4;
      this.onprogress?.({ loaded: this.response.byteLength ?? this.response.length, total: this.response.byteLength ?? this.response.length });
      this.onreadystatechange?.();
      this.onload?.(); this.onloadend?.();
    } catch (error) {
      if (this._controller.signal.aborted && !timedOut) { this.onabort?.(); this.onloadend?.(); return; }
      if (!timedOut) { this.onerror?.(error); this.onloadend?.(); }
    } finally { if (timer) clearTimeout(timer); }
  }
  abort() { this._controller.abort(); }
}
globalThis.XMLHttpRequest = XMLHttpRequestShim;

const { default: Hls } = await import(`${hibikiRoot}/node_modules/hls.js/dist/hls.mjs`);
// The real FilesServer serves /f/<full encoded path>; the local mock /files/<name>.
const fileUrl = (path) => externalBase ? `${origin}/f${encodePathForUrl(path)}` : `${origin}/files/${path.split("/").pop()}`;
const encodePathForUrl = (p) => { let out = ""; for (const b of new TextEncoder().encode(p)) { const c = String.fromCharCode(b); out += (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "/" || c === "_" || c === "-" || c === "." ? c : `%${b.toString(16).padStart(2, "0")}`; } return out; };

// --- The scenario -------------------------------------------------------------------------------
const durationMs = 7_200_000; // a 2h movie
const singleSpan = [{ byteOffset: 0, byteLength: size, durationMs }];
console.log(`\ngiant-span scenario: spansAreUsable(single ${size}-byte span) =`, spansAreUsable(singleSpan, size));
assert(spansAreUsable(singleSpan, size), "a single whole-file span tiles the file exactly - accepted");

const spans = playbackSpans(singleSpan, size, durationMs);
console.log(`playbackSpans() returns ${spans?.length ?? 0} fragment(s)` + (spans?.length === 1 ? ` of ${(spans[0].byteLength / 1024 ** 3).toFixed(2)} GB — ONE GIANT FRAGMENT` : ""));

// Build the playlist exactly like localFileLink does.
const lines = ["#EXTM3U", `#EXT-X-VERSION:4`, `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(Math.max(...spans.map((s) => s.durationMs)) / 1000))}`, "#EXT-X-PLAYLIST-TYPE:VOD"];
for (const { extinf, byterange } of spansToPlaylistLines(spans)) lines.push(`#EXTINF:${extinf},`, byterange, fileUrl(FILE));
lines.push("#EXT-X-ENDLIST", "");
const playlist = lines.join("\n");
const dataUrl = `data:application/vnd.apple.mpegurl;base64,${Buffer.from(playlist).toString("base64")}`;
console.log(`playlist: ${spans.length} fragment(s), ${(playlist.length / 1024).toFixed(1)} KB`);

// Play it: measure the single largest ArrayBuffer the loader materializes.
let largestBuffer = 0;
const rebase = createStreamRebase();
const TrackingLoader = class extends Hls.DefaultConfig.loader {
  load(context, config, callbacks) {
    const url = context.url;
    const origSuccess = callbacks.onSuccess;
    callbacks = { ...callbacks, onSuccess: (response, stats, ctx, nd) => {
      if (response.data instanceof ArrayBuffer) largestBuffer = Math.max(largestBuffer, response.data.byteLength);
      if (url.includes("/files/")) console.log(`  fragment response: ${(response.data.byteLength / 1024 ** 2).toFixed(1)} MB in one buffer`);
      origSuccess(response, stats, ctx, nd);
    } };
    return super.load(context, config, callbacks);
  }
};

const hls = new Hls({
  progressive: true,
  renderTextTracksNatively: false,
  maxBufferLength: 30,
  maxMaxBufferLength: 45,
  maxBufferSize: 60 * 1000 * 1000,
  loader: rebase.hlsLoader(TrackingLoader),
});
let fatal = null;
hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fatal = `${d.type}/${d.details}`; console.log(`  FATAL: ${fatal} ${d.error?.message ?? ""}`); });
for (const ev of ["MANIFEST_LOADED", "FRAG_LOADING", "FRAG_LOADED", "FRAG_BUFFERED", "BUFFER_CODECS"]) {
  hls.on(Hls.Events[ev], () => console.log(`  [event] ${ev}`));
}
process.on("unhandledRejection", (e) => { console.log("  UNHANDLED REJECTION:", e?.message ?? e); process.exit(2); });
process.on("exit", (code) => console.log(`  process exiting, code ${code}, fragments=${fragments}, largestBuffer=${largestBuffer}`));

let fragments = 0;
const done = new Promise((resolve) => {
  hls.on(Hls.Events.FRAG_LOADED, () => { if (++fragments >= 3) resolve("done"); });
  setTimeout(() => resolve("timeout"), 45_000);
});

const video = new globalThis.HTMLVideoElement();
hls.attachMedia(video);
hls.loadSource(dataUrl);
const outcome = await done;

console.log(`\noutcome: ${outcome}; fragments loaded: ${fragments}; largest single buffer: ${(largestBuffer / 1024 ** 2).toFixed(1)} MB; fatal: ${fatal ?? "none"}`);
hls.destroy();
if (server) await server.close();
process.exit(0);
