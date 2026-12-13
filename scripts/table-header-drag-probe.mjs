/** Header alignment while a table scrolls sideways (draft PR #577).
 *
 * Not part of test:browser. Prints one RESULT line per gesture, GEOM lines
 * for the gutter, and CAPTURE / PNG / ENDCAPTURE blocks for the stills.
 * The worktree on the runner is deleted, so the pictures are on stdout.
 *
 * Chrome must stay within 1 CSS pixel on every sampled frame. A Chrome case
 * at CPU 6x over that limit exits 2. A gesture that records no frames, or a
 * classic bar that never appears, exits 1. Firefox numbers are quoted; a
 * missing Firefox is FIREFOX_SKIP and does not by itself fail the run.
 * Real Windows and real RDP are not this machine.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { findChrome } from "./browser-driver.mjs";
import { mediaFeatures } from "./browser-page.mjs";

const dist = resolve(import.meta.dir, "../dist");
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function findPlaywright(kind) {
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root).filter((name) => name.startsWith(kind)).sort();
  const tails = kind === "firefox"
    ? ["firefox/firefox", "firefox/firefox-bin"]
    : ["chrome-linux64/chrome", "chrome-linux/chrome"];
  for (let i = dirs.length - 1; i >= 0; i--) {
    for (const tail of tails) {
      const candidate = join(root, dirs[i], tail);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function chromePath() {
  try {
    return findChrome();
  } catch {
    const cached = findPlaywright("chromium");
    if (cached) return cached;
    throw new Error("Chrome not found on PATH or in the Playwright cache");
  }
}

function pageHtml(prefix) {
  return `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="${prefix}/vlist.css">
<link rel="stylesheet" href="${prefix}/vlist-table.css">
<style>
  body { margin: 16px; background: #fff; }
  #host { width: 420px; height: 320px; }
</style>
<div id="host"></div>
<script type="module">
const q = new URLSearchParams(location.search);
const { createVList, table, columnPin, scrollbar } = await import("${prefix}/index.js");
const pins = q.get("pins") === "both";
const bar = q.get("bar") === "on";
const mode = q.get("mode") || "native";
const columns = [
  { key: "name", label: "Name", width: 160 },
  { key: "a", label: "Alpha", width: 240 },
  { key: "b", label: "Beta", width: 240 },
  { key: "c", label: "Gamma", width: 240 },
  { key: "d", label: "Delta", width: 240 },
  { key: "kind", label: "Kind", width: 160 },
];
if (pins) {
  columns[0].pin = "left";
  columns[columns.length - 1].pin = "right";
}
const features = pins ? [columnPin()] : [];
const plugins = [table({
  rowHeight: 36,
  headerHeight: 36,
  columnBorders: true,
  rowBorders: true,
  columns,
  features,
})];
if (bar) plugins.push(scrollbar({ autoHide: false }));
try {
  window.list = createVList({
    container: "#host",
    items: Array.from({ length: 40 }, (_, id) => ({
      id,
      name: "Name " + id,
      a: "Alpha " + id,
      b: "Beta " + id,
      c: "Gamma " + id,
      d: "Delta " + id,
      kind: "File",
    })),
    item: { height: 36, template: (row) => "<span>" + row.name + "</span>" },
    scroll: { mode },
  }, plugins);
} catch (error) {
  window.mountError = String(error && error.stack || error);
}
const box = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
};
window.measure = () => {
  const root = document.querySelector(".vlist");
  const vp = root && root.querySelector(".vlist-viewport");
  const headers = root ? [...root.querySelectorAll(".vlist-table-header-cell")] : [];
  const row = root && root.querySelector(".vlist-table-row");
  const cells = row ? [...row.querySelectorAll(".vlist-table-cell")] : [];
  const n = Math.min(headers.length, cells.length);
  let dA = 0;
  let dPinL = 0;
  let dPinR = 0;
  for (let i = 0; i < n; i++) {
    const hb = headers[i].getBoundingClientRect();
    const cb = cells[i].getBoundingClientRect();
    const d = Math.max(Math.abs(hb.left - cb.left), Math.abs(hb.right - cb.right));
    if (d > dA) dA = d;
    if (i === 0) dPinL = d;
    if (i === n - 1) dPinR = d;
  }
  return {
    t: performance.now(),
    scrollLeft: vp ? vp.scrollLeft : 0,
    n,
    dA,
    dPinL,
    dPinR,
  };
};
window.geometry = () => {
  const root = document.querySelector(".vlist");
  const vp = root && root.querySelector(".vlist-viewport");
  const header = root && root.querySelector(".vlist-table-header");
  const rowgroup = root && root.querySelector(".vlist-table-header-rowgroup");
  const pinR = root && root.querySelector(".vlist-table-header-cell--pin-right");
  const scroll = root && root.querySelector(".vlist-table-header-scroll");
  return {
    measure: window.measure(),
    gutterVar: root ? root.style.getPropertyValue("--vlist-table-gutter") : "",
    maxVar: root ? root.style.getPropertyValue("--vlist-table-max-x") : "",
    barY: vp ? vp.offsetWidth - vp.clientWidth : 0,
    barX: vp ? vp.offsetHeight - vp.clientHeight : 0,
    scrollWidth: vp ? vp.scrollWidth : 0,
    clientWidth: vp ? vp.clientWidth : 0,
    scrollHeight: vp ? vp.scrollHeight : 0,
    clientHeight: vp ? vp.clientHeight : 0,
    overflowX: vp ? getComputedStyle(vp).overflowX : "",
    inline: scroll ? scroll.style.transform : "",
    computed: scroll ? getComputedStyle(scroll).transform : "",
    root: box(root),
    viewport: box(vp),
    header: box(header),
    rowgroup: box(rowgroup),
    pinRight: box(pinR),
    cls: root ? root.className : "",
  };
};
window.supportsReport = () => {
  const css = typeof CSS !== "undefined" && typeof CSS.supports === "function" ? CSS.supports.bind(CSS) : null;
  const scroll = document.querySelector(".vlist-table-header-scroll");
  const pin = document.querySelector(".vlist-table-header-cell--pin-left");
  const anims = (el) => !el ? [] : el.getAnimations().map((a) => ({
    name: a.animationName || "",
    playState: a.playState,
    timeline: a.timeline && a.timeline.constructor ? a.timeline.constructor.name : "",
  }));
  return {
    scope: css ? css("timeline-scope: --a") : false,
    scroll: css ? css("scroll-timeline: --a inline") : false,
    animation: css ? css("animation-timeline: --a") : false,
    headerAnims: anims(scroll),
    pinAnims: anims(pin),
  };
};
window.gesturePoint = () => {
  const vp = document.querySelector(".vlist-viewport").getBoundingClientRect();
  return { x: vp.left + vp.width / 2, y: vp.top + Math.min(90, vp.height / 2) };
};
window.startSample = () => {
  window.__samples = [];
  window.__sampling = true;
  const tick = () => {
    if (!window.__sampling) return;
    window.__samples.push(window.measure());
    requestAnimationFrame(tick);
  };
  window.__samples.push(window.measure());
  requestAnimationFrame(tick);
};
window.stopSample = () => {
  window.__sampling = false;
  const samples = window.__samples || [];
  samples.push(window.measure());
  return samples;
};
window.freezeDuring = (ms) => {
  const before = window.measure();
  const start = performance.now();
  while (performance.now() - start < ms) {}
  const after = window.measure();
  return { before, after, froze: performance.now() - start };
};
window.resetScroll = () => {
  const vp = document.querySelector(".vlist-viewport");
  if (window.list && window.list.scrollToIndex) window.list.scrollToIndex(0);
  vp.scrollLeft = 0;
  vp.scrollTop = 0;
};
window.thumbPoint = (kind) => {
  const root = document.querySelector(".vlist");
  const vp = root.querySelector(".vlist-viewport");
  const vpBox = vp.getBoundingClientRect();
  if (kind === "custom") {
    const thumb = root.querySelector(".vlist-scrollbar--horizontal .vlist-scrollbar__thumb");
    if (!thumb) return { kind: "none", reason: "no custom horizontal thumb" };
    const t = thumb.getBoundingClientRect();
    const track = thumb.parentElement.getBoundingClientRect();
    if (t.width < 2 || t.height < 2) return { kind: "none", reason: "custom thumb has no box" };
    return {
      kind: "custom",
      x: t.left + Math.min(12, t.width / 2),
      y: t.top + t.height / 2,
      travel: Math.max(0, track.width - t.width),
      max: Math.max(0, vp.scrollWidth - vp.clientWidth),
    };
  }
  const thick = vp.offsetHeight - vp.clientHeight;
  if (thick < 4) return { kind: "none", reason: "native bar thinner than 4px", thick };
  const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
  const thumbW = vp.clientWidth * vp.clientWidth / vp.scrollWidth;
  const travel = Math.max(0, vp.clientWidth - thumbW);
  return {
    kind: "native",
    x: vpBox.left + thumbW / 2,
    y: vpBox.bottom - thick / 2,
    travel,
    max,
    thick,
  };
};
window.ready = true;
</script>`;
}

function fileResponse(file) {
  try {
    if (!statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  return new Response(Bun.file(file));
}

function fetchOld() {
  try {
    const dir = mkdtempSync(join(tmpdir(), "vlist-390-"));
    const tgz = join(dir, "vlist-3.9.0.tgz");
    execFileSync("curl", ["-fsSL", "-o", tgz, "https://registry.npmjs.org/vlist/-/vlist-3.9.0.tgz"], {
      timeout: 60000,
    });
    execFileSync("tar", ["-xzf", tgz, "-C", dir]);
    const oldDist = join(dir, "package", "dist");
    for (const name of ["index.js", "vlist.css", "vlist-table.css"]) {
      if (!existsSync(join(oldDist, name))) throw new Error(`3.9.0 dist is missing ${name}`);
    }
    console.log("OLD_OK 3.9.0");
    return oldDist;
  } catch (error) {
    console.log("OLD_SKIP", error instanceof Error ? error.message : String(error));
    return null;
  }
}

const oldDist = fetchOld();
const branchHtml = pageHtml("");
const oldHtml = pageHtml("/old");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path.includes("..")) return new Response("bad path", { status: 400 });
    if (path === "/") return new Response(branchHtml, { headers: { "Content-Type": "text/html" } });
    if (path === "/old") return new Response(oldHtml, { headers: { "Content-Type": "text/html" } });
    if (path.startsWith("/old/")) {
      if (!oldDist) return new Response("no old build", { status: 404 });
      const file = fileResponse(join(oldDist, path.slice("/old/".length)));
      return file ?? new Response("missing", { status: 404 });
    }
    const file = fileResponse(join(dist, path.slice(1)));
    return file ?? new Response("missing", { status: 404 });
  },
});

function round(n) {
  return Math.round(n * 100) / 100;
}

function summarize(samples) {
  if (!samples || samples.length === 0) {
    return { frames: 0, scrollStart: null, scrollEnd: null, maxDA: null, maxPinL: null, maxPinR: null, achieved: null };
  }
  let maxDA = 0;
  let maxPinL = 0;
  let maxPinR = 0;
  for (const sample of samples) {
    if (sample.n < 1) continue;
    if (sample.dA > maxDA) maxDA = sample.dA;
    if (sample.dPinL > maxPinL) maxPinL = sample.dPinL;
    if (sample.dPinR > maxPinR) maxPinR = sample.dPinR;
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  const moved = last.scrollLeft - first.scrollLeft;
  return {
    frames: samples.length,
    aligned: samples.filter((sample) => sample.n > 0).length,
    scrollStart: round(first.scrollLeft),
    scrollEnd: round(last.scrollLeft),
    maxDA: round(maxDA),
    maxPinL: round(maxPinL),
    maxPinR: round(maxPinR),
    achieved: dt > 0 ? round(Math.abs(moved) / dt * 1000) : null,
  };
}

async function prepare(page, viewport) {
  await page.setViewport({ width: 980, height: 760, deviceScaleFactor: 1, hasTouch: true, ...viewport });
  try {
    const cdp = await page.createCDPSession();
    await cdp.send("Emulation.setEmulatedMedia", { features: mediaFeatures() });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }).catch(() => {});
    return cdp;
  } catch (error) {
    console.log("CDP_SKIP", error instanceof Error ? error.message : String(error));
    return null;
  }
}

async function settle(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function capture(page, name, note) {
  const clip = await page.evaluate(() => {
    const root = document.querySelector(".vlist");
    const r = root.getBoundingClientRect();
    return { x: Math.max(0, r.x - 2), y: Math.max(0, r.y - 2), width: r.width + 4, height: r.height + 4 };
  });
  const png = Buffer.from(await page.screenshot({ type: "png", clip }));
  const b64 = png.toString("base64");
  const geo = await page.evaluate(() => window.geometry());
  console.log("NOTE", name, note);
  console.log("GEOM", name, JSON.stringify(geo));
  console.log("CAPTURE", name, b64.length);
  for (let i = 0; i < b64.length; i += 120) console.log("PNG", name, b64.slice(i, i + 120));
  console.log("ENDCAPTURE", name);
}

function launchChrome(executablePath, disableGpu) {
  const args = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-features=OverlayScrollbar"];
  if (disableGpu) args.push("--disable-gpu");
  return puppeteer.launch({
    headless: true,
    executablePath,
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args,
  });
}

async function openPage(browser, spec) {
  const page = await browser.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", spec.label, err.message));
  const cdp = await prepare(page, { deviceScaleFactor: spec.dpr });
  const prefix = spec.build === "old" ? "/old" : "";
  const query = new URLSearchParams({ pins: spec.pins, bar: spec.bar, mode: spec.mode });
  await page.goto(`${server.url.origin}${prefix}?${query}`, { waitUntil: "networkidle0", timeout: 20000 });
  await page.waitForFunction(() => window.ready, { timeout: 10000 });
  const mountError = await page.evaluate(() => window.mountError || "");
  if (mountError) return { page, cdp, mountError, geo: null };
  await settle(page);
  const geo = await page.evaluate(() => window.geometry());
  return { page, cdp, mountError: "", geo };
}

async function setCpu(cdp, rate) {
  if (!cdp) return false;
  try {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    return true;
  } catch (error) {
    console.log("CPU_SKIP", rate, error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function runTouch(page, cdp, speed, freeze) {
  if (!cdp) return { error: "no-cdp", frames: 0 };
  const point = await page.evaluate(() => window.gesturePoint());
  let last = null;
  for (const sign of [1, -1]) {
    await page.evaluate(() => window.resetScroll());
    await settle(page);
    await page.evaluate(() => window.startSample());
    const gesture = cdp.send("Input.synthesizeScrollGesture", {
      x: point.x,
      y: point.y,
      xDistance: sign * 280,
      yDistance: 0,
      speed,
      gestureSourceType: "touch",
      preventFling: true,
    });
    let freezeReport = null;
    if (freeze) {
      await sleep(30);
      freezeReport = await page.evaluate((ms) => window.freezeDuring(ms), 250);
    }
    try {
      await gesture;
    } catch (error) {
      await page.evaluate(() => window.stopSample());
      return { error: error instanceof Error ? error.message : String(error), frames: 0, sign };
    }
    const samples = await page.evaluate(() => window.stopSample());
    const summary = summarize(samples);
    const paint = await page.evaluate(() => window.supportsReport());
    last = { ...summary, sign, method: "synthesize", paint, freeze: freezeReport };
    if (Math.abs(summary.scrollEnd - summary.scrollStart) >= 20) return last;
  }
  // Headless Chrome accepts the synthesized gesture and then leaves scrollLeft
  // at 0 unless a real touch stream hits the viewport. The finger moves left
  // first (content follows, scrollLeft rises), then the other way.
  for (const distance of [-280, 280]) {
    const dragged = await dispatchTouch(page, cdp, point, speed, distance, freeze);
    last = dragged;
    if (Math.abs(dragged.scrollEnd - dragged.scrollStart) >= 20) return dragged;
  }
  return last;
}

async function dispatchTouch(page, cdp, point, speed, distance, freeze) {
  const duration = Math.abs(distance) / speed * 1000;
  const steps = Math.max(6, Math.round(duration / 16));
  const stepMs = duration / steps;
  await page.evaluate(() => window.resetScroll());
  await settle(page);
  await page.evaluate(() => window.startSample());
  const stream = (async () => {
    const at = (type, x) => cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: point.y, id: 1, radiusX: 2, radiusY: 2 }],
    });
    await at("touchStart", point.x);
    for (let i = 1; i <= steps; i++) {
      await at("touchMove", point.x + distance * (i / steps));
      await sleep(stepMs);
    }
    await at("touchEnd", point.x);
  })();
  let freezeReport = null;
  if (freeze) {
    await sleep(30);
    freezeReport = await page.evaluate((ms) => window.freezeDuring(ms), 250);
  }
  await stream;
  const samples = await page.evaluate(() => window.stopSample());
  const paint = await page.evaluate(() => window.supportsReport());
  return { ...summarize(samples), sign: Math.sign(distance), method: "dispatch", paint, freeze: freezeReport };
}

async function dragThumb(page, point, speed) {
  const ratio = point.travel > 1 ? point.max / point.travel : 1;
  const pointer = Math.min(point.travel * 0.7, 280 / ratio);
  const duration = Math.max(48, (pointer * ratio) / speed * 1000);
  const steps = Math.max(6, Math.round(duration / 16));
  await page.evaluate(() => window.resetScroll());
  await settle(page);
  await page.evaluate(() => window.startSample());
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(point.x + pointer * (i / steps), point.y);
    await sleep(duration / steps);
  }
  await page.mouse.up();
  const samples = await page.evaluate(() => window.stopSample());
  return { skipped: false, kind: "native", thick: point.thick, ...summarize(samples) };
}

async function runThumb(page, speed) {
  const point = await page.evaluate(() => window.thumbPoint("native"));
  if (point.kind !== "native") {
    return { skipped: true, reason: point.reason, thick: point.thick ?? null, frames: 0 };
  }
  let grabbed = null;
  for (const dy of [0, -3, 3, -6, 6]) {
    await page.evaluate(() => window.resetScroll());
    await settle(page);
    const y = point.y + dy;
    const before = await page.evaluate(() => window.measure().scrollLeft);
    await page.mouse.move(point.x, y);
    await page.mouse.down();
    await page.mouse.move(point.x + 14, y);
    await sleep(40);
    const after = await page.evaluate(() => window.measure().scrollLeft);
    await page.mouse.up();
    if (Math.abs(after - before) >= 8) {
      grabbed = { ...point, y };
      break;
    }
  }
  if (!grabbed) return { skipped: false, error: "thumb not grabbed", thick: point.thick, frames: 0 };
  return dragThumb(page, grabbed, speed);
}

function baseResult(spec, extra) {
  return {
    build: spec.build,
    browser: spec.browser,
    gpu: spec.gpu,
    dpr: spec.dpr,
    pins: spec.pins,
    bar: spec.bar,
    mode: spec.mode,
    speed: spec.speed,
    cpu: spec.cpu,
    ...extra,
  };
}

let exitCode = 0;
let stop = false;
const worst = [];

function noteResult(spec, result) {
  const row = baseResult(spec, result);
  console.log("RESULT", JSON.stringify(row));
  const chromeDrag = spec.browser === "chrome" && spec.build === "branch" && (spec.kind === "touch" || spec.kind === "thumb");
  const moved = result.scrollStart != null && Math.abs(result.scrollEnd - result.scrollStart) >= 20;
  const over = result.maxDA != null && result.maxDA > 1;
  const sawCells = result.aligned == null || result.aligned > 0;
  if (chromeDrag && (result.frames === 0 || !sawCells)) exitCode = Math.max(exitCode, 1);
  if (chromeDrag && !result.skipped && !result.error && !moved) exitCode = Math.max(exitCode, 1);
  if (chromeDrag && over) {
    worst.push(row);
    if (spec.cpu === 6 && result.cpuApplied !== false) {
      stop = true;
      exitCode = 2;
      console.log("STOP", JSON.stringify(row));
    } else {
      exitCode = Math.max(exitCode, 1);
    }
  }
  if (chromeDrag && spec.cpu === 6 && result.cpuApplied === false) exitCode = Math.max(exitCode, 1);
}

async function compositor(cdp) {
  if (!cdp) return { error: "no-cdp" };
  const counts = [];
  const onChange = (event) => counts.push(event.layers ? event.layers.length : 0);
  cdp.on("LayerTree.layerTreeDidChange", onChange);
  try {
    await cdp.send("LayerTree.enable");
    await sleep(300);
    return { layerEvents: counts };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    cdp.off("LayerTree.layerTreeDidChange", onChange);
  }
}

async function runChrome(disableGpu) {
  const executablePath = chromePath();
  const browser = await launchChrome(executablePath, disableGpu);
  const child = browser.process();
  for (const stream of [child?.stdin, child?.stdout, child?.stderr]) stream?.unref?.();
  console.log("BROWSER", disableGpu ? "chrome-no-gpu" : "chrome", await browser.version(), executablePath);
  try {
    if (!disableGpu) {
      const probe = await openPage(browser, {
        label: "gutter", build: "branch", pins: "both", bar: "off", mode: "native", dpr: 1,
      });
      if (probe.mountError) {
        console.log("RESULT", JSON.stringify({ kind: "gutter", error: probe.mountError }));
        exitCode = Math.max(exitCode, 1);
      } else {
        console.log("SUPPORTS", JSON.stringify(await probe.page.evaluate(() => window.supportsReport())));
        console.log("GEOM", "gutter-right-pin", JSON.stringify(probe.geo));
        if (!probe.geo || probe.geo.barY < 4 || probe.geo.barX < 4) {
          console.log("CLASSIC_BAR_MISSING", JSON.stringify(probe.geo));
          exitCode = Math.max(exitCode, 1);
        }
        await capture(
          probe.page,
          "gutter-right-pin",
          "Classic LTR, right pin, scroll 0. Header stops at the viewport; the rowgroup spans the root.",
        );
      }
      await probe.page.close();

      const stills = [
        ["native-bar-off-scroll0", "Native, custom bar off, scroll 0, both bars.", { pins: "none", bar: "off", mode: "native" }],
        ["native-bar-on-scroll0", "Native, custom bar on, scroll 0, both bars.", { pins: "none", bar: "on", mode: "native" }],
        ["synthetic-bar-on-scroll0", "Synthetic, custom bar on, scroll 0.", { pins: "none", bar: "on", mode: "synthetic" }],
        ["auto-bar-off-scroll0", "Auto, custom bar off, scroll 0.", { pins: "none", bar: "off", mode: "auto" }],
      ];
      for (const [name, note, opts] of stills) {
        const opened = await openPage(browser, { label: name, build: "branch", dpr: 1, ...opts });
        if (opened.mountError) {
          console.log("RESULT", JSON.stringify({ kind: "still", name, error: opened.mountError }));
          exitCode = Math.max(exitCode, 1);
        } else {
          await capture(opened.page, name, note);
        }
        await opened.page.close();
      }
      const mid = await openPage(browser, {
        label: "mid", build: "branch", pins: "none", bar: "off", mode: "native", dpr: 1,
      });
      await mid.page.evaluate(() => {
        const vp = document.querySelector(".vlist-viewport");
        vp.scrollTop = (vp.scrollHeight - vp.clientHeight) / 2;
      });
      await settle(mid.page);
      await capture(mid.page, "native-bar-off-mid", "Native, custom bar off, vertical mid-list, horizontal origin.");
      await mid.page.close();
    }

    const speeds = [2000, 320];
    const cpus = disableGpu ? [6] : [1, 6];
    const pins = ["none", "both"];
    for (const pin of pins) {
      for (const speed of speeds) {
        for (const cpu of cpus) {
          if (disableGpu && !(speed === 2000)) continue;
          const spec = {
            label: `touch-${pin}-${speed}-${cpu}`,
            build: "branch",
            browser: "chrome",
            gpu: !disableGpu,
            dpr: 1,
            pins: pin,
            bar: "off",
            mode: "native",
            speed,
            cpu,
            kind: "touch",
          };
          const opened = await openPage(browser, spec);
          const cpuApplied = await setCpu(opened.cdp, cpu);
          const touch = await runTouch(opened.page, opened.cdp, speed, false);
          noteResult(spec, { kind: "touch", cpuApplied, ...touch });
          if (!disableGpu && pin === "both" && speed === 2000 && cpu === 1 && touch && touch.frames > 0) {
            await capture(opened.page, "native-bar-off-after-drag", "Native, custom bar off, both pins, after a 2000 px/s touch gesture.");
            console.log("COMPOSITOR", JSON.stringify(await compositor(opened.cdp)));
          }
          await setCpu(opened.cdp, 1);
          await opened.page.close();

          if (!disableGpu) {
            const thumbSpec = { ...spec, kind: "thumb", label: `thumb-${pin}-${speed}-${cpu}` };
            const thumbPage = await openPage(browser, thumbSpec);
            const thumbCpu = await setCpu(thumbPage.cdp, cpu);
            const thumb = await runThumb(thumbPage.page, speed);
            noteResult(thumbSpec, { ...thumb, kind: "thumb", cpuApplied: thumbCpu });
            await setCpu(thumbPage.cdp, 1);
            await thumbPage.page.close();
          }
        }
      }
    }

    if (!disableGpu) {
      const freezeSpec = {
        label: "freeze",
        build: "branch",
        browser: "chrome",
        gpu: true,
        dpr: 1,
        pins: "both",
        bar: "off",
        mode: "native",
        speed: 2000,
        cpu: 1,
        kind: "freeze",
      };
      const opened = await openPage(browser, freezeSpec);
      const touch = await runTouch(opened.page, opened.cdp, 2000, true);
      const freeze = touch && touch.freeze;
      console.log("RESULT", JSON.stringify(baseResult(freezeSpec, {
        kind: "freeze",
        ...touch,
        freeze: freeze ? {
          froze: round(freeze.froze),
          beforeLeft: round(freeze.before.scrollLeft),
          afterLeft: round(freeze.after.scrollLeft),
          beforeDA: round(freeze.before.dA),
          afterDA: round(freeze.after.dA),
          beforePinL: round(freeze.before.dPinL),
          afterPinL: round(freeze.after.dPinL),
          beforePinR: round(freeze.before.dPinR),
          afterPinR: round(freeze.after.dPinR),
        } : null,
      })));
      await opened.page.close();

      for (const dpr of [1.25, 1.5]) {
        const spec = {
          label: `dpr-${dpr}`,
          build: "branch",
          browser: "chrome",
          gpu: true,
          dpr,
          pins: "both",
          bar: "off",
          mode: "native",
          speed: 2000,
          cpu: 1,
          kind: "touch",
        };
        const openedDpr = await openPage(browser, spec);
        await capture(openedDpr.page, `dpr-${dpr}`, `Classic, both pins, scroll 0, device scale ${dpr}.`);
        const touch = await runTouch(openedDpr.page, openedDpr.cdp, 2000, false);
        noteResult(spec, { kind: "touch", cpuApplied: true, ...touch });
        await openedDpr.page.close();
      }

      if (oldDist) {
        for (const pin of ["none", "both"]) {
          const spec = {
            label: `old-${pin}`,
            build: "old",
            browser: "chrome",
            gpu: true,
            dpr: 1,
            pins: pin,
            bar: "off",
            mode: "native",
            speed: 2000,
            cpu: 1,
            kind: "touch",
          };
          const openedOld = await openPage(browser, spec);
          if (openedOld.mountError) {
            console.log("OLD_SKIP", pin, openedOld.mountError.split("\n")[0]);
          } else {
            if (pin === "none") {
              await capture(openedOld.page, "old-3.9.0-scroll0", "vlist 3.9.0, native, custom bar off, scroll 0.");
            }
            const touch = await runTouch(openedOld.page, openedOld.cdp, 2000, false);
            console.log("RESULT", JSON.stringify(baseResult(spec, { kind: "touch", ...touch })));
            if (pin === "none" && touch && touch.frames > 0) {
              await capture(openedOld.page, "old-3.9.0-after-drag", "vlist 3.9.0 after a 2000 px/s touch gesture.");
            }
          }
          await openedOld.page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

async function runFirefox() {
  const executablePath = process.env.FIREFOX_PATH && existsSync(process.env.FIREFOX_PATH)
    ? process.env.FIREFOX_PATH
    : ["/usr/bin/firefox", "/usr/bin/firefox-esr"].find((candidate) => existsSync(candidate))
      ?? findPlaywright("firefox");
  if (!executablePath) {
    console.log("FIREFOX_SKIP binary not found");
    return;
  }
  let browser;
  try {
    browser = await puppeteer.launch({
      browser: "firefox",
      headless: true,
      executablePath,
      protocolTimeout: 120000,
      timeout: 120000,
    });
  } catch (error) {
    console.log("FIREFOX_SKIP", error instanceof Error ? error.message : String(error));
    return;
  }
  console.log("BROWSER firefox", await browser.version(), executablePath);
  try {
    for (const pin of ["none", "both"]) {
      for (const speed of [2000, 320]) {
        const spec = {
          label: `ff-${pin}-${speed}`,
          build: "branch",
          browser: "firefox",
          gpu: true,
          dpr: 1,
          pins: pin,
          bar: "off",
          mode: "native",
          speed,
          cpu: 1,
          kind: "touch",
        };
        let opened;
        try {
          opened = await openPage(browser, spec);
        } catch (error) {
          console.log("FIREFOX_SKIP", pin, speed, error instanceof Error ? error.message : String(error));
          return;
        }
        if (opened.mountError) {
          console.log("RESULT", JSON.stringify(baseResult(spec, { kind: "touch", error: opened.mountError })));
        } else {
          const touch = await runTouch(opened.page, opened.cdp, speed, false);
          console.log("RESULT", JSON.stringify(baseResult(spec, { ...touch, kind: "touch" })));
          const thumb = await runThumb(opened.page, speed);
          console.log("RESULT", JSON.stringify(baseResult(spec, { ...thumb, kind: "thumb", cpu: 1 })));
        }
        await opened.page.close();
      }
    }
  } catch (error) {
    console.log("FIREFOX_SKIP", error instanceof Error ? error.message : String(error));
  } finally {
    await browser.close();
  }
}

try {
  console.log("PROBE_START", server.url.href);
  await runChrome(false);
  await runChrome(true);
  await runFirefox();
} finally {
  server.stop(true);
}

if (stop) console.log("STOP chrome 6x exceeded 1px");
console.log("PROBE_DONE", JSON.stringify({ exitCode, stop, worst: worst.length }));
process.exitCode = exitCode;
