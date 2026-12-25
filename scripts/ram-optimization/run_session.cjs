#!/usr/bin/env node
/**
 * One scripted app session, measured at every stage. Stages:
 *   boot, idle-30s, reading (chapter open through the real router, 50 pages
 *   scrolled through in webtoon mode), idle-after-reading.
 *
 * CDP drives the real UI: navigate to the reader route the app itself would
 * build, with the seeded chapter. PSS per process from /proc smaps_rollup
 * (the honest equivalent of Windows' Private Working Set).
 *
 * Usage: run_session.js <label> <resultsDir>
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const WebSocket = require("ws");

const LABEL = process.argv[2];
const OUT = process.argv[3];
// Unpackaged Electron puts userData at ~/.config/Electron; a dedicated HOME per label
// keeps sessions separate and findable (the db seed needs the real schema the app made).
const HOME = path.join("/tmp", `hibiki-home-${LABEL}`);
// Verified against a branded build: the packaged app's userData directory stays "hibiki-desktop"
// (Electron uses the executable/package name, not electron-builder's productName), so a branded
// build measures here unchanged.
const USERDATA = path.join(HOME, ".config", "hibiki-desktop");
// The packaged app (release/linux-unpacked) - the form actually delivered: bundled
// Electron, resources/migrations for the db, productName userData (hibiki-desktop).
const PKG = path.join(__dirname, "../../release/linux-unpacked");
// The executable keeps electron-builder's file-safe name ("hibiki-desktop") even when the
// productName is branded - only the userData directory follows the product name.
const ELECTRON = path.join(PKG, "hibiki-desktop");
const MAIN = undefined;

const results = [];
const pssOf = (pid) => {
  try {
    const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const m = /^Pss:\s+(\d+) kB/m.exec(rollup);
    return m ? Number(m[1]) * 1024 : 0;
  } catch { return 0; }
};
const cmdlineOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "); } catch { return ""; } };

function treeOf(root) {
  // pid -> {ppid, pss, kind}
  const procs = {};
  for (const ent of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(ent)) continue;
    const pid = Number(ent);
    let ppid = 0;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      ppid = Number(/\)\s+\S\s+(\d+)/.exec(stat)?.[1] ?? 0);
    } catch { continue; }
    if (pssOf(pid) === 0 && pid !== root) continue;
    const cmd = cmdlineOf(pid);
    const kind = pid === root ? "main"
      : cmd.includes("--type=renderer") ? "renderer"
      : cmd.includes("--type=gpu-process") ? "gpu"
      : cmd.includes("--type=utility") ? "utility"
      : cmd.includes("zygote") ? "zygote" : "other";
    procs[pid] = { ppid, kind };
  }
  const rows = [];
  for (const [pid, { ppid, kind }] of Object.entries(procs)) {
    let cur = Number(pid), depth = 0, inTree = false;
    while (cur && depth < 12) {
      if (Number(cur) === root) { inTree = true; break; }
      cur = procs[cur]?.ppid ?? 0; depth++;
    }
    if (inTree) rows.push({ pid: Number(pid), kind, pss: pssOf(Number(pid)) });
  }
  return rows;
}

function stage(name) {
  // the launcher main pid: we spawned it
  const rows = treeOf(child.pid);
  const per = {};
  let total = 0;
  for (const r of rows) { total += r.pss; per[r.kind] = (per[r.kind] ?? 0) + Math.round(r.pss / 1048576); }
  console.log(`  ${name}: PSS total ${Math.round(total / 1048576)} MB ${JSON.stringify(per)}`);
  results.push({ label: LABEL, stage: name, totalBytes: total, perProcessMb: per, pids: rows.map((r) => [r.pid, r.kind]) });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on("error", reject);
  });
}

function cdp(ws) {
  let seq = 0;
  const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) { const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); }
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(HOME, { recursive: true });

  // Boot-1's only job: create + migrate the db (the seed needs the schema), and get
  // far enough that Local Storage exists - the onboarding flag goes there next.
  child = spawn(ELECTRON, ["--no-sandbox", "--remote-debugging-port=9333"], {
    env: { ...process.env, HOME, ELECTRON_ENABLE_LOGGING: "0" },
    stdio: "ignore",
  });
  // Boot-1's only job: create + migrate the db. Wait until the schema exists
  // (poll it), because the renderer's first query is what triggers migrations.
  const dbPath = path.join(USERDATA, "hibiki.db");
  let tablesOk = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try {
      const { execSync } = require("node:child_process");
      execSync(`python3 -c "import sqlite3;c=sqlite3.connect('${dbPath}');c.execute('select 1 from downloaded_chapters limit 1')"`, { stdio: "pipe" });
      tablesOk = true; break;
    } catch (e) { if (i % 5 === 4) console.log("  schema not yet:", e.stderr?.toString().slice(0, 90) ?? "?"); }
  }
  console.log("  schema ready:", tablesOk);
  // Flip the onboarding flag in the running page (localStorage lives in LevelDB):
  // otherwise the app sits on its welcome wizard and no route ever mounts.
  try {
    const tabs = await getJson("http://127.0.0.1:9333/json");
    const page = tabs.find((t) => t.type === "page");
    if (page) {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
      const pending = new Map();
      ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result); } });
      const send = (method, params = {}) => new Promise((resolve, reject) => { const id = Math.floor(Math.random() * 1e9); pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
      await send("Runtime.evaluate", { expression: "localStorage.setItem('hibiki-ui', JSON.stringify({state:{onboardingCompleted:true},version:0}))" });
      ws.close();
      console.log("  onboarding flag set");
    }
  } catch (e) { console.log("  onboarding flag failed:", e.message); }
  child.kill(); child.kill("SIGKILL");
  await new Promise((r) => { child.once("exit", r); setTimeout(r, 3000); });
  // SEED_PAGES sizes the seeded chapter (50 = the RAM-measurement size; 200 = the reader stress size).
require("node:child_process").execSync(`python3 ${path.join(__dirname, "seed_chapter.py")} ${USERDATA} ${process.env.SEED_PAGES ?? "50"}`, { stdio: "inherit" });

  child = spawn(ELECTRON, ["--no-sandbox", "--remote-debugging-port=9333"], {
    env: { ...process.env, HOME, ELECTRON_ENABLE_LOGGING: "0" },
    stdio: "ignore",
  });
  await sleep(9000); // window, splash, first queries
  stage("boot");
  await sleep(21000);
  stage("idle-30s");

  // CDP: drive the reader
  try {
    const tabs = await getJson("http://127.0.0.1:9333/json");
    const page = tabs.find((t) => t.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 });
    await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
    const send = cdp(ws);
    await send("Runtime.enable");
    // Hash-routed app loaded over file:// - navigate within its own origin, then let
    // the app's own router mount the reader.
    const evalNav = await send("Runtime.evaluate", {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        location.hash = "#/read/apkm:testsrc/m1/c1";
        await new Promise(r => setTimeout(r, 6000));
        const root = document.querySelector("[data-reader-root]");
        const imgs = [...(root?.querySelectorAll("img") ?? [])];
        const scroller = root?.querySelector(".overflow-y-auto");
        return {
          reader: !!root,
          imgCount: imgs.length,
          srcSample: imgs.slice(0, 2).map(i => i.src.slice(0, 70)),
          completeCount: imgs.filter(i => i.complete).length,
          scrollerHeight: scroller?.scrollHeight ?? null,
          scrollerClient: scroller?.clientHeight ?? null,
          rootText: root?.innerText?.slice(0, 100) ?? null,
        };
      })()`,
    });
    console.log("  nav:", JSON.stringify(evalNav.result?.value ?? evalNav));stage("reading-opened");
    // Scroll through all 50 pages: 30 steps through the container
    const scrollProbe = await send("Runtime.evaluate", {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const root = document.querySelector("[data-reader-root]");
        const scroller = root?.querySelector(".overflow-y-auto");
        if (!scroller) return { err: "no scroller" };
        const loadedBefore = [...document.images].filter(i => i.complete && i.naturalWidth > 0).length;
        const distance = scroller.scrollHeight - scroller.clientHeight;
        for (let i = 1; i <= 12; i++) {
          scroller.scrollTop = (distance / 12) * i;
          scroller.dispatchEvent(new Event("scroll"));
          await new Promise(r => setTimeout(r, 300));
        }
        await new Promise(r => setTimeout(r, 1500));
        return {
          scrolledTo: Math.round(scroller.scrollTop), height: scroller.scrollHeight,
          loadedBefore, loadedAfter: [...document.images].filter(i => i.complete && i.naturalWidth > 0).length,
          imgs: document.images.length,
        };
      })()`,
    });
    console.log("  scroll:", JSON.stringify(scrollProbe.result?.value ?? scrollProbe));stage("reading-scrolled-50");
    await sleep(5000);
    stage("idle-after-reading");
    ws.close();
  } catch (e) {
    console.log("  cdp-error:", e.message);
    stage("cdp-failed");
  }

  child.kill(); child.kill("SIGKILL");
  try { child.kill("SIGKILL"); } catch {}
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `session-${LABEL}.json`);
  fs.writeFileSync(file, JSON.stringify(results, null, 1));
  console.log("saved", file);
}

let child;
main().catch((e) => { console.error(e); try { child.kill("SIGKILL"); } catch {} process.exit(1); });
