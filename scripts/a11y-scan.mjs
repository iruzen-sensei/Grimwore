#!/usr/bin/env node
// The a11y scan harness: axe-core over the running app's routes, desktop and phone modes, via CDP.
// The phone pass injects the same `mobile` class the Android build bakes in (lib/mobile.ts) and
// emulates a 390x844 viewport, so both layouts of the same app get scanned from one desktop boot.
// Usage: node scripts/a11y-scan.mjs <debugPort> <desktop|mobile> <route> [<route> ...]
// Emits one JSON line per route: { label, route, total, violations: [{ id, impact, help, nodes, selector }] }.
import { readFileSync } from "node:fs";
import http from "node:http";
import WebSocket from "ws";

const PORT = Number(process.argv[2]);
const MODE = process.argv[3];
const ROUTES = process.argv.slice(4);
const AXE = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");
let injectedScriptId;

function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => (b ? resolve(JSON.parse(b)) : reject(new Error("empty"))));
    }).on("error", reject);
  });
}

async function main() {
  const targets = await getJson("/json/list");
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  let seq = 0;
  const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    const v = r.result ?? {};
    if (v.exceptionDetails) throw new Error(v.exceptionDetails.exception?.description ?? v.exceptionDetails.text);
    return v.result?.value;
  };

  if (MODE === "mobile") {
    await send("Page.enable");
    // documentElement is null while the document is still being created, so the class add has
    // to survive that moment (readystatechange 'interactive' fires before the bundle's own
    // deferred module scripts run, which is when lib/mobile's `isMobile` const reads it).
    const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
      source: "(function(){var a=function(){document.documentElement.classList.add('mobile')};document.documentElement?a():document.addEventListener('readystatechange',function(){if(document.readyState==='interactive')a()})})()",
    });
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
    });
    await send("Page.reload");
    await new Promise((r) => setTimeout(r, 5000));
    const isMobile = await evaluate("document.documentElement.classList.contains('mobile')");
    if (!isMobile) throw new Error("mobile class did not apply after reload - phone tree was not scanned");
    injectedScriptId = identifier;
  } else {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await new Promise((r) => setTimeout(r, 600));
  }

  await evaluate(AXE);
  let lastHash = await evaluate("location.hash");

  for (const route of ROUTES) {
    const hash = `#${route.startsWith("/") ? route : `/${route}`}`;
    if (hash !== lastHash) {
      await evaluate(`location.hash = ${JSON.stringify(hash)}`);
      lastHash = hash;
    }
    await new Promise((r) => setTimeout(r, 2000)); // render + data settle
    const result = await evaluate(`axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      resultTypes: ["violations"],
    }).then((r) => JSON.stringify(r.violations.map((v) => ({
      id: v.id, impact: v.impact, help: v.help,
      nodes: v.nodes.length,
      selector: (v.nodes[0]?.target ?? []).join(" ").slice(0, 140),
    }))))`, true);
    const violations = JSON.parse(result);
    console.log(JSON.stringify({ label: MODE, route, total: violations.length, violations }));
    await new Promise((r) => setTimeout(r, 250));
  }
  // Leave the app as found: no lingering new-document injection, desktop metrics.
  if (injectedScriptId !== undefined) {
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: injectedScriptId });
    await send("Emulation.clearDeviceMetricsOverride");
    await send("Page.reload");
  }
  ws.close();
}

main().catch((e) => { console.error("SCAN_FAILED", e.message); process.exit(1); });
