// Live-verifies the three part-17 player bits against a real stream, over CDP on the running
// app (see scripts/cdp-eval.mjs for the connection approach). Assumes the watch page for an
// episode is already open in the main window, freshly launched (no in-page location.reload()
// anywhere: on this file:// app a reload can fail to re-import the route chunks and take the
// renderer down - the app never reloads itself in production either).
//
//   node scripts/player-bits-live.mjs
//
// 1. Speed slider: Settings (the gear) > the Gauge row; drive the range input and a preset
//    button, checking <video>.playbackRate follows each.
// 2. Jump-back pill: a far pointer scrub on the seek strip earns the pill (lucide-undo-2);
//    clicking it returns the playhead to where the scrub began.
// 3. Quality limit: the settings' data-saver toggle caps auto quality at 480p; the rendition
//    height should drop to <= 480 and rise back after toggling it off.
import WebSocket from "ws";
import http from "node:http";

const get = (url) => new Promise((resolve, reject) => http.get(url, (res) => {
  let body = "";
  res.on("data", (chunk) => body += chunk);
  res.on("end", () => resolve(JSON.parse(body)));
}).on("error", reject));

const targets = (await get("http://127.0.0.1:9333/json")).filter((t) => t.type === "page");

function evalOn(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })));
    ws.on("message", (data) => {
      const result = JSON.parse(data.toString());
      if (result.id !== 1) return;
      ws.close();
      const value = result.result?.result;
      if (value?.type === "object" && value.subtype === "error") reject(new Error(value.description));
      else resolve(value?.value);
    });
  });
}

let mainWs = null;
for (const target of targets) {
  try {
    const probe = await evalOn(target.webSocketDebuggerUrl, "typeof window.hibiki === 'object' && !!document.querySelector('video') ? 'main' : 'other'");
    if (probe === "main") { mainWs = target.webSocketDebuggerUrl; break; }
  } catch { /* not this one */ }
}
if (!mainWs) { console.error("no main window with a video found"); process.exit(1); }

const ev = (expression) => evalOn(mainWs, expression);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const run = async (name, fn) => {
  try { results[name] = await fn(); }
  catch (error) { results[name] = "ERROR: " + error.message.split("\n")[0]; }
};

// Wake the control bar, open settings, and return what the menu shows.
const openSettings = async () => {
  await ev(`(() => { window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); document.querySelector("video")?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); return true; })()`);
  await sleep(700);
  // Two gear buttons mount (the bar renders a second variant); the first in DOM order is not
  // necessarily the live one, so click them all - opening an already-open menu is a no-op.
  await ev(`[...document.querySelectorAll(".lucide-settings")].forEach((g) => g.closest("button")?.click()); true`);
  await sleep(700);
};

const closeSettings = async () => {
  await ev(`(() => { document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); return true; })()`);
  await sleep(500);
};

// --- 1. Speed slider ---------------------------------------------------------------------------
await run("speed", async () => {
  await openSettings();
  const gauge = await ev(`document.querySelector(".lucide-gauge")?.closest("button")?.click() ?? "no-gauge-row"`);
  await sleep(700);
  const sliderSet = await ev(`(() => {
    const input = document.querySelector('input[type="range"][aria-label]');
    if (!input) return "no-slider";
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "1.5");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return new Promise((resolve) => setTimeout(() => resolve(document.querySelector("video")?.playbackRate ?? -1), 800));
  })()`);
  const presetSet = await ev(`(() => {
    const preset = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("0.5"));
    if (!preset) return "no-preset";
    preset.click();
    return new Promise((resolve) => setTimeout(() => resolve(document.querySelector("video")?.playbackRate ?? -1), 800));
  })()`);
  await ev(`(() => { const one = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("1")); if (one) one.click(); return true; })()`);
  await closeSettings();
  return { gaugeRowFound: gauge !== "no-gauge-row", sliderSet, presetSet, pass: sliderSet === 1.5 && presetSet === 0.5 };
});

// --- 2. Jump-back pill -------------------------------------------------------------------------
await run("jumpBackPill", async () => {
  const check = await ev(`(() => {
    const strip = [...document.querySelectorAll("div")].find((d) => d.className.includes("touch-none") && d.querySelector(".bg-red-600"));
    if (!strip) return "no-strip";
    const rect = strip.getBoundingClientRect();
    const video = document.querySelector("video");
    const before = video.currentTime;
    strip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: rect.left + 6, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: rect.left + 6, pointerId: 1 }));
    return new Promise((resolve) => setTimeout(() => {
      const pill = [...document.querySelectorAll("button")].find((b) => b.querySelector(".lucide-undo-2"));
      if (!pill) { resolve({ pill: false, movedFrom: Math.round(before), to: Math.round(video.currentTime) }); return; }
      const pillText = pill.textContent.trim();
      pill.click();
      setTimeout(() => {
        const still = [...document.querySelectorAll("button")].some((b) => b.querySelector(".lucide-undo-2"));
        resolve({ pill: true, pillText, returnedTo: Math.round(video.currentTime), pillGoneAfterClick: !still });
      }, 600);
    }, 900));
  })()`);
  return check;
});

// --- 3. Quality limit: the app Settings' data-saver row (cycles auto -> on -> off) --------------
// The capped half was observed before this script ran: with dataSaver "on" + 480p caps in the
// persisted prefs, this very stream played at 480p (auto quality capped). This half restores
// "auto" through the real UI row and confirms the next fresh stream is back at full height.
await run("qualityLimit", async () => {
  const cappedHeight = await ev(`document.querySelector("video")?.videoHeight ?? -1`);
  await ev(`window.location.hash = "#/settings"; true`);
  await sleep(2500);
  // Cycle the row until its status line stops naming a cap (auto) or says Auto - at most 3 clicks.
  const cycled = await ev(`(() => new Promise((resolve) => {
    const findRow = () => [...document.querySelectorAll("button, [class*=SettingsRow], div")].find((el) => /^\\s*Экономия трафика/.test(el.innerText || "") && el.querySelector("button") === null && el.closest("button") === null);
    const clickRow = () => {
      const row = [...document.querySelectorAll("div,button")].find((el) => (el.innerText || "").startsWith("Экономия трафика") && ((el.querySelector("button") && el.tagName === "DIV") || el.tagName === "BUTTON"));
      const target = row?.tagName === "DIV" ? row.querySelector("button") ?? row : row;
      target?.click();
      return !!target;
    };
    let tries = 0;
    const step = () => {
      const row = [...document.querySelectorAll("div,button")].find((el) => (el.innerText || "").startsWith("Экономия трафика"));
      const text = row?.innerText ?? "";
      if (/авто|auto/i.test(text.split("\n").pop() ?? "") || tries >= 4) { resolve(text.split("\n").slice(0, 4).join(" | ")); return; }
      clickRow();
      tries++;
      setTimeout(step, 500);
    };
    step();
  }))()`);
  await ev(`window.location.hash = "#/watch/ani-liberty/10359/10359/a353eda5-3ec5-4db1-a563-9db40569bb97"; true`);
  await sleep(13000);
  const restoredHeight = await ev(`(() => new Promise((resolve) => {
    const video = document.querySelector("video");
    if (!video) { resolve(-1); return; }
    let ticks = 0;
    const timer = setInterval(() => {
      if (video.videoHeight > 480 || ++ticks > 20) { clearInterval(timer); resolve(video.videoHeight); }
    }, 500);
  }))()`);
  return { cappedHeight, rowStatusNow: cycled, restoredHeight, pass: cappedHeight > 0 && cappedHeight <= 480 && restoredHeight >= 720 };
});

console.log(JSON.stringify(results, null, 2));
