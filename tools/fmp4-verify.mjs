// fMP4 downloaded-episode playback through the app's own code, at scale.
//
// The app downloads an fMP4 HLS stream as: init segment file + one concatenated .m4s file of all
// segments, recording per-segment spans. Playback builds a data: playlist with #EXT-X-MAP pointing
// at the init file and #EXT-X-BYTERANGE fragments over the concatenated file, played by real hls.js.
// This exercises the exact path a movie link in fMP4 form takes - never covered by any test.
//
// Run from the repo root:  node tools/fmp4-verify.mjs /tmp/fmp4-test
import { createServer } from "node:http";
import { open, stat, readFile } from "node:fs/promises";
import path from "node:path";

const hibikiRoot = process.cwd();
const { playbackSpans, spansToPlaylistLines } = await import(`${hibikiRoot}/src/renderer/src/lib/downloadSpans.ts`);
const { createStreamRebase } = await import(`${hibikiRoot}/src/renderer/src/lib/streamRebase.ts`);

const DIR = process.argv[2] ?? "/tmp/fmp4-test";
const m3u8 = await readFile(path.join(DIR, "stream.m3u8"), "utf8");

// --- replicate the app's download: parse the playlist exactly like prepareHlsTrack does ----------
const lines = m3u8.split("\n");
const segmentUris = [];
const segmentDurationMs = [];
let initUri = null;
let durationMs = 0;
let pendingExtinf = 0;
for (const line of lines) {
  if (line.startsWith("#EXT-X-MAP:")) { initUri = /URI="([^"]+)"/.exec(line)?.[1] ?? null; continue; }
  const extinf = /^#EXTINF:([\d.]+)/.exec(line);
  if (extinf) { pendingExtinf = Number(extinf[1]); continue; }
  if (!line || line.startsWith("#")) continue;
  segmentUris.push(line);
  durationMs += pendingExtinf;
  segmentDurationMs.push(Math.round(pendingExtinf * 1000));
  pendingExtinf = 0;
}
console.log(`source stream: ${segmentUris.length} fMP4 segments, init=${initUri}, total ${(durationMs / 1000).toFixed(0)}s`);

// Concatenate exactly like the downloader: sequential appends, spans recorded per segment.
const concatFile = path.join(DIR, "Episode.concat.m4s");
const spans = [];
{
  const out = await open(concatFile, "w");
  let offset = 0;
  for (const [i, uri] of segmentUris.entries()) {
    const bytes = await readFile(path.join(DIR, uri));
    await out.write(bytes);
    spans.push({ byteOffset: offset, byteLength: bytes.byteLength, durationMs: segmentDurationMs[i] });
    offset += bytes.byteLength;
  }
  await out.close();
}
const size = (await stat(concatFile)).size;
console.log(`concatenated file: ${(size / 1024 / 1024).toFixed(1)} MB, ${spans.length} recorded spans`);

// --- the app's serving layer (LocalFiles.java semantics) ----------------------------------------
const server = createServer(async (req, res) => {
  const name = decodeURIComponent(req.url.replace(/^\/files\//, ""));
  const filePath = path.join(DIR, name);
  let fileSize;
  try { fileSize = (await stat(filePath)).size; } catch { return res.writeHead(404).end(); }
  const m = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
  const start = m ? Number(m[1]) : 0;
  const end = m ? (m[2] ? Math.min(Number(m[2]), fileSize - 1) : fileSize - 1) : fileSize - 1;
  const handle = await open(filePath, "r");
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  res.setHeader("Content-Type", name.endsWith(".m4s") ? "video/mp4" : "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", String(end - start + 1));
  if (m) res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
  res.writeHead(m ? 206 : 200);
  for (let pos = start; pos <= end; ) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - pos + 1), pos);
    if (bytesRead === 0) break;
    res.write(Buffer.from(buffer.subarray(0, bytesRead))); // copy: the view would be overwritten
    pos += bytesRead;
  }
  res.end();
  await handle.close();
});
const port = 18600;
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const origin = `http://127.0.0.1:${port}`;
const fileUrl = (p) => `${origin}/files/${path.basename(p)}`;

// --- browser shims --------------------------------------------------------------------------------
globalThis.location = { origin, href: `${origin}/` };
globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.document = { get baseURI() { return `${origin}/index.html`; } };
globalThis.performance ??= (await import("node:perf_hooks")).performance;

class FakeSourceBuffer {
  constructor(mime) { this.mimeType = mime; this.updating = false; this._listeners = {}; this.buffered = { length: 0, start: () => 0, end: () => 0 }; }
  addEventListener(n, fn) { (this._listeners[n] ??= []).push(fn); }
  removeEventListener(n) { delete this._listeners[n]; }
  appendBuffer(data) { this.updating = true; queueMicrotask(() => { this.updating = false; for (const fn of this._listeners.updateend ?? []) fn({ type: "updateend" }); this.onupdateend?.(); }); }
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
globalThis.URL.revokeObjectURL = (url) => blobRegistry.delete(url);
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
  constructor() { this.readyState = 0; this.status = 0; this.response = null; this.responseText = ""; this.responseType = "text"; this._headers = {}; }
  open(m, u) { this._method = m; this._url = u; this.readyState = 1; }
  setRequestHeader(n, v) { this._headers[n] = v; }
  getResponseHeader(n) { return this._responseHeaders?.[String(n).toLowerCase()] ?? null; }
  getAllResponseHeaders() { return ""; }
  overrideMimeType() {}
  set timeout(ms) { this._timeoutMs = ms; }
  get timeout() { return this._timeoutMs ?? 0; }
  async send() {
    let timedOut = false;
    const controller = new AbortController();
    this._controller = controller;
    const timer = this._timeoutMs ? setTimeout(() => { timedOut = true; controller.abort(); this.ontimeout?.(); }, this._timeoutMs) : null;
    try {
      const response = await fetch(this._url, { method: this._method, headers: this._headers, signal: controller.signal });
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
      if (controller.signal.aborted && !timedOut) { this.onabort?.(); this.onloadend?.(); return; }
      if (!timedOut) { this.onerror?.(error); this.onloadend?.(); }
    } finally { if (timer) clearTimeout(timer); }
  }
  abort() { this._controller?.abort(); }
}
globalThis.XMLHttpRequest = XMLHttpRequestShim;
const { default: Hls } = await import(`${hibikiRoot}/node_modules/hls.js/dist/hls.mjs`);

// --- build the playlist exactly like the watch route's localFileLink ------------------------------
const playSpans = playbackSpans(spans, size, durationMs);
console.log(`playbackSpans: ${playSpans.length} fragments (largest ${(Math.max(...playSpans.map((s) => s.byteLength)) / 1024 / 1024).toFixed(1)} MB)`);
const initUrl = fileUrl(path.join(DIR, initUri));
const target = Math.max(...playSpans.map((s) => s.durationMs));
const pl = [
  "#EXTM3U",
  `#EXT-X-VERSION:6`,
  `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(target / 1000))}`,
  "#EXT-X-PLAYLIST-TYPE:VOD",
  `#EXT-X-MAP:URI="${initUrl}"`,
];
for (const { extinf, byterange } of spansToPlaylistLines(playSpans)) pl.push(`#EXTINF:${extinf},`, byterange, fileUrl(concatFile));
pl.push("#EXT-X-ENDLIST", "");
const dataUrl = `data:application/vnd.apple.mpegurl;base64,${Buffer.from(pl.join("\n")).toString("base64")}`;

// --- play it ----------------------------------------------------------------------------------------
let largest = 0;
const rebase = createStreamRebase();
const hls = new Hls({
  progressive: true, // the app turns this on for downloaded files
  renderTextTracksNatively: false,
  maxBufferLength: 30, maxMaxBufferLength: 45, maxBufferSize: 60 * 1000 * 1000,
  loader: rebase.hlsLoader(class extends Hls.DefaultConfig.loader {
    load(context, config, callbacks) {
      const ok = callbacks.onSuccess;
      callbacks = { ...callbacks, onSuccess: (r, s, c, n) => { if (r.data instanceof ArrayBuffer) largest = Math.max(largest, r.data.byteLength); ok(r, s, c, n); } };
      super.load(context, config, callbacks);
    }
  }),
});
let fatal = null;
hls.on(Hls.Events.ERROR, (_e, d) => {
  if (d.fatal) { fatal = `${d.type}/${d.details}`; console.log(`  FATAL ${fatal} ${d.error?.message ?? ""}`); }
});
let frags = 0;
let initLoaded = false;
const done = new Promise((resolve) => {
  hls.on(Hls.Events.FRAG_LOADED, () => { if (++frags >= 10) resolve("done"); });
  hls.on(Hls.Events.BUFFER_CODECS, (e, d) => { initLoaded = true; });
  setTimeout(() => resolve("timeout"), 60_000);
});
const video = new globalThis.HTMLVideoElement();
hls.attachMedia(video);
hls.loadSource(dataUrl);
const outcome = await done;
const appends = video._attributes; // unused; appends go to the fake source buffers
console.log(`outcome: ${outcome}; fragments=${frags}; init parsed (BUFFER_CODECS)=${initLoaded}; largest buffer=${(largest / 1024 / 1024).toFixed(1)} MB; fatal=${fatal ?? "none"}`);
hls.destroy();
server.close();
process.exit(outcome === "done" && !fatal ? 0 : 1);
