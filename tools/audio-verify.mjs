// Separate-audio downloaded playback: the app downloads video and audio as two concatenated .ts
// files with their own spans, then plays them through one synthetic master playlist that pairs
// them (hlsSeparateAudio.ts). Real streams from ffmpeg, the app's real playlist builders, real
// hls.js. This shape was never covered by any test.
//
// Run from the repo root:  node tools/audio-verify.mjs /tmp/audio-test
import { createServer } from "node:http";
import { open, stat, readFile } from "node:fs/promises";
import path from "node:path";

const hibikiRoot = process.cwd();
const { playbackSpans, spansToPlaylistLines } = await import(`${hibikiRoot}/src/renderer/src/lib/downloadSpans.ts`);
const { createStreamRebase } = await import(`${hibikiRoot}/src/renderer/src/lib/streamRebase.ts`);
const { separateAudioMaster } = await import(`${hibikiRoot}/src/renderer/src/lib/hlsSeparateAudio.ts`);

const DIR = process.argv[2] ?? "/tmp/audio-test";

// Parse a playlist the way the app's prepareHlsTrack does.
const parse = (m3u8) => {
  const segmentUris = [], segmentDurationMs = [];
  let durationMs = 0, pendingExtinf = 0, initUri = null;
  for (const line of m3u8.split("\n")) {
    if (line.startsWith("#EXT-X-MAP:")) { initUri = /URI="([^"]+)"/.exec(line)?.[1] ?? null; continue; }
    const extinf = /^#EXTINF:([\d.]+)/.exec(line);
    if (extinf) { pendingExtinf = Number(extinf[1]); continue; }
    if (!line || line.startsWith("#")) continue;
    segmentUris.push(line);
    durationMs += pendingExtinf;
    segmentDurationMs.push(Math.round(pendingExtinf * 1000));
    pendingExtinf = 0;
  }
  return { segmentUris, segmentDurationMs, durationMs, initUri };
};

// Concatenate each track like the downloader does, recording spans.
const concatTrack = async (m3u8Name, outName) => {
  const { segmentUris, segmentDurationMs, durationMs, initUri } = parse(await readFile(path.join(DIR, m3u8Name), "utf8"));
  const outFile = path.join(DIR, outName);
  const spans = [];
  const out = await open(outFile, "w");
  let offset = 0;
  for (const [i, uri] of segmentUris.entries()) {
    const bytes = await readFile(path.join(DIR, uri));
    await out.write(bytes);
    spans.push({ byteOffset: offset, byteLength: bytes.byteLength, durationMs: segmentDurationMs[i] });
    offset += bytes.byteLength;
  }
  await out.close();
  return { outFile, spans, durationMs, size: (await stat(outFile)).size };
};
const video = await concatTrack("video.m3u8", "Episode.video.ts");
const audio = await concatTrack("audio.m3u8", "Episode.audio.aac.ts");
console.log(`video: ${(video.size / 1024 / 1024).toFixed(1)} MB in ${video.spans.length} spans; audio: ${(audio.size / 1024 / 1024).toFixed(1)} MB in ${audio.spans.length} spans`);

// --- serving (LocalFiles.java semantics) ----------------------------------------------------------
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
  res.setHeader("Content-Type", "video/mp2t");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", String(end - start + 1));
  if (m) res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
  res.writeHead(m ? 206 : 200);
  for (let pos = start; pos <= end; ) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - pos + 1), pos);
    if (bytesRead === 0) break;
    res.write(Buffer.from(buffer.subarray(0, bytesRead)));
    pos += bytesRead;
  }
  res.end();
  await handle.close();
});
const port = 18700;
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const origin = `http://127.0.0.1:${port}`;
const fileUrl = (p) => `${origin}/files/${path.basename(p)}`;

// --- browser shims (same as the other harnesses) ---------------------------------------------------
globalThis.location = { origin, href: `${origin}/` };
globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.document = { get baseURI() { return `${origin}/index.html`; } };
globalThis.performance ??= (await import("node:perf_hooks")).performance;
class FakeSourceBuffer {
  constructor(mime) { this.mimeType = mime; this.updating = false; this._listeners = {}; this.buffered = { length: 0, start: () => 0, end: () => 0 }; }
  addEventListener(n, fn) { (this._listeners[n] ??= []).push(fn); }
  removeEventListener(n) { delete this._listeners[n]; }
  appendBuffer() { this.updating = true; queueMicrotask(() => { this.updating = false; for (const fn of this._listeners.updateend ?? []) fn({ type: "updateend" }); this.onupdateend?.(); }); }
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
  constructor() { this.readyState = 0; this.currentTime = 0; this.paused = true; this.duration = NaN; this.buffered = { length: 0, start: () => 0, end: () => 0 }; this._attributes = {}; this._listeners = {}; this.videoTracks = makeTrackList(); this.audioTracks = makeTrackList(); this.textTracks = makeTrackList(); }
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

// --- the app's dual playlist + synthetic master -----------------------------------------------------
const buildPlaylist = (track) => {
  const spans = playbackSpans(track.spans, track.size, track.durationMs);
  const target = Math.max(...spans.map((s) => s.durationMs));
  const lines = ["#EXTM3U", "#EXT-X-VERSION:4", `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(target / 1000))}`, "#EXT-X-PLAYLIST-TYPE:VOD"];
  for (const { extinf, byterange } of spansToPlaylistLines(spans)) lines.push(`#EXTINF:${extinf},`, byterange, fileUrl(track.outFile));
  lines.push("#EXT-X-ENDLIST", "");
  return `data:application/vnd.apple.mpegurl;base64,${Buffer.from(lines.join("\n")).toString("base64")}`;
};
// The watch route hands hls.js a master playlist made of these two, exactly like the app does for
// a separate-audio stream; the manifest loader answers the master itself.
const videoPlaylist = buildPlaylist(video);
const audioPlaylist = buildPlaylist(audio);
const masterUrl = "data:application/vnd.apple.mpegurl;base64,MA=="; // placeholder URL hls.js loads first
const master = separateAudioMaster(videoPlaylist, audioPlaylist);
console.log(`master playlist (${master.length} bytes): ${master.split("\n").length} lines`);

// syntheticManifestLoader: answers the master-manifest request with our text (the app's own).
const makeSyntheticLoader = (Base, manifestUrl, manifest) => class extends Base {
  load(context, config, callbacks) {
    if (context.type !== "manifest" || context.url !== manifestUrl) return super.load(context, config, callbacks);
    this.synthetic = true;
    const now = performance.now();
    const stats = { aborted: false, loaded: manifest.length, retry: 0, total: manifest.length, chunkCount: 0, bwEstimate: 0, loading: { start: now, first: now, end: now }, parsing: { start: now, end: now }, buffering: { start: 0, first: 0, end: 0 } };
    queueMicrotask(() => { if (this.synthetic) callbacks.onSuccess({ url: manifestUrl, data: manifest }, stats, context, null); });
  }
  abort() { this.synthetic = false; super.abort(); }
  destroy() { this.synthetic = false; super.destroy(); }
};

const rebase = createStreamRebase();
let largest = 0;
const Tracking = class extends Hls.DefaultConfig.loader {
  load(context, config, callbacks) {
    const ok = callbacks.onSuccess;
    callbacks = { ...callbacks, onSuccess: (r, s, c, n) => { if (r.data instanceof ArrayBuffer) largest = Math.max(largest, r.data.byteLength); ok(r, s, c, n); } };
    super.load(context, config, callbacks);
  }
};
const hls = new Hls({
  progressive: true,
  renderTextTracksNatively: false,
  maxBufferLength: 30, maxMaxBufferLength: 45, maxBufferSize: 60 * 1000 * 1000,
  loader: makeSyntheticLoader(Tracking, masterUrl, master),
});
let fatal = null;
hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) { fatal = `${d.type}/${d.details}`; console.log(`  FATAL ${fatal} ${d.error?.message ?? ""}`); } });
let videoFrags = 0, audioFrags = 0;
let codecs = null;
const done = new Promise((resolve) => {
  hls.on(Hls.Events.FRAG_LOADED, (_e, d) => {
    if (d.frag?.type === "audio" || /audio/.test(d.frag?.url ?? "")) audioFrags++; else videoFrags++;
    if (videoFrags >= 6 && audioFrags >= 6) resolve("done");
  });
  hls.on(Hls.Events.BUFFER_CODECS, (_e, d) => { codecs = `${d.video ? "video" : ""}${d.audio ? "+audio" : ""}`; });
  setTimeout(() => resolve("timeout"), 60_000);
});
const el = new globalThis.HTMLVideoElement();
hls.attachMedia(el);
hls.loadSource(masterUrl);
const outcome = await done;
console.log(`outcome: ${outcome}; videoFrags=${videoFrags} audioFrags=${audioFrags}; codecs=${codecs ?? "none"}; largest buffer=${(largest / 1024 / 1024).toFixed(1)} MB; fatal=${fatal ?? "none"}`);
hls.destroy();
server.close();
process.exit(outcome === "done" && !fatal ? 0 : 1);
