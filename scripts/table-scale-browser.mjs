/**
 * vlist v3.10.0 — table() at scale, measured in a real browser.
 *
 * Build first (`bun run build`), then run this with a Chrome available (it serves
 * with `Bun.serve`, so it runs under bun):
 *   bun scripts/table-scale-browser.mjs
 *
 * For each case it reports: the time from `createVList` to the first painted
 * frame, the JS heap after the first render and after a scroll, the frame rate
 * during a trusted CDP scroll gesture, and whether the list is on the native or
 * the synthetic input driver — read from the `scroll:mode` event and from the
 * synthetic driver's own scrollbar class, not from the documentation.
 *
 * The scroll is one method for every case: a CDP `Input.synthesizeScrollGesture`
 * of 2000 px at 2000 px/s starting at the centre of the viewport, with the page
 * counting requestAnimationFrame callbacks for the duration of the gesture.
 */
import { resolve } from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
import { findChrome } from "./browser-driver.mjs";

const root = resolve(import.meta.dir, "../dist"); // Bun: import.meta.dir

const pageHtml = (spec) => `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css"><link rel="stylesheet" href="/vlist-table.css">
<style>html,body{margin:0;background:#fff}#host{width:900px;height:600px}</style>
<div id="host"></div>
<script type="module">
import {createVList,table} from '/index.js';
const spec = ${JSON.stringify(spec)};
const modes = [];
const errors = [];
const items = spec.kind === 'table'
  ? Array.from({length: spec.rows}, (_, id) => ({id, name: 'Name ' + id, a: id, b: id * 2}))
  : Array.from({length: spec.rows}, (_, id) => ({id}));
const columns = [
  {key: 'id', label: '#', width: 120},
  {key: 'name', label: 'Name', width: 260},
  {key: 'a', label: 'A', width: 120},
  {key: 'b', label: 'B', width: 120},
];
const config = {container: '#host', items, item: {height: 40, template: (i) => '<span>' + i.id + '</span>'}};
const plugins = spec.kind === 'table' ? [table({rowHeight: 40, columns})] : [];

const t0 = performance.now();
const list = createVList(config, plugins);
const createMs = performance.now() - t0;
list.on('scroll:mode', (event) => modes.push(event.mode));
list.on('error', (event) => errors.push(String(event.context)));

window.frames = 0; window.framesStart = null; window.framesEnd = null;
const countFrame = () => { window.frames++; if (window.framesEnd === null) requestAnimationFrame(countFrame); };
window.startFrames = () => { window.frames = 0; window.framesEnd = null; window.framesStart = performance.now(); requestAnimationFrame(countFrame); };
window.stopFrames = () => { window.framesEnd = performance.now(); };
window.frameStats = () => ({frames: window.frames, elapsedMs: window.framesEnd === null ? null : window.framesEnd - window.framesStart});

const viewport = document.querySelector('.vlist-viewport');
const content = document.querySelector('.vlist-content');
const box = viewport.getBoundingClientRect();
window.probe = () => ({
  createMs,
  rowsInDom: document.querySelectorAll('.vlist-item, .vlist-table-row').length,
  contentHeight: content ? content.style.height : null,
  viewportScrollTop: viewport.scrollTop,
  scrollPosition: list.getScrollPosition(),
  customScrollbar: viewport.classList.contains('vlist-viewport--custom-scrollbar'),
  modes: modes.slice(),
  errors: errors.slice(),
  centre: {x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2)},
});
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
window.firstFrameMs = performance.now() - t0;
window.ready = true;
</script>`;

let currentSpec = null;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/") return new Response(pageHtml(currentSpec), { headers: { "Content-Type": "text/html" } });
    // Every file the build produced: the synthetic driver is a separate chunk and
    // a 404 for it leaves the list native with an error event, not a swap.
    const file = Bun.file(root + path);
    if (await file.exists()) return new Response(file);
    return new Response("", { status: 404 });
  },
});

const heapMB = async (cdp) => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const metric = metrics.find((entry) => entry.name === "JSHeapUsedSize");
  return metric ? Math.round(metric.value / 1024 / 1024) : null;
};

const browser = await puppeteer.launch({
  headless: true,
  executablePath: findChrome(),
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-precise-memory-info"],
});
const results = [];
try {
  const all = [
    { label: "plain list, 1M rows", kind: "plain", rows: 1_000_000 },
    { label: "table(), 100k rows (native reference)", kind: "table", rows: 100_000 },
    { label: "table(), 1M rows", kind: "table", rows: 1_000_000 },
    { label: "table(), 10M rows", kind: "table", rows: 10_000_000 },
  ];
  // CASES=smoke runs the cheap case only, to check the harness before the big ones.
  const cases = process.env.CASES === "smoke" ? all.slice(1, 2) : all;
  for (const spec of cases) {
    currentSpec = spec;
    const tab = await browser.newPage();
    await tab.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
    const cdp = await tab.createCDPSession();
    await cdp.send("Performance.enable");
    const startedAt = Date.now();
    await tab.goto(server.url.href, { waitUntil: "load", timeout: 900_000 });
    await tab.waitForFunction(() => window.ready === true, { timeout: 900_000 });
    const pageToReadyMs = Date.now() - startedAt;
    const firstFrameMs = await tab.evaluate(() => window.firstFrameMs);
    // The synthetic driver is a separate chunk, loaded on first need: give the
    // swap time to happen and record whether it did, and after how long.
    const swapStartedAt = Date.now();
    let swapWaitMs = null;
    try {
      await tab.waitForFunction(
        () => window.probe().modes.length > 0 || window.probe().customScrollbar,
        { timeout: 10_000, polling: 50 },
      );
      swapWaitMs = Date.now() - swapStartedAt;
    } catch {
      swapWaitMs = null;
    }
    const before = await tab.evaluate(() => window.probe());
    const heapAfterRender = await heapMB(cdp);

    await tab.evaluate(() => window.startFrames());
    await cdp.send("Input.synthesizeScrollGesture", {
      x: before.centre.x,
      y: before.centre.y,
      yDistance: -2000,
      speed: 2000,
      gestureSourceType: "mouse",
    });
    const frames = await tab.evaluate(() => (window.stopFrames(), window.frameStats()));
    const after = await tab.evaluate(() => window.probe());
    const heapAfterScroll = await heapMB(cdp);
    const fps = frames.elapsedMs ? Math.round((frames.frames / frames.elapsedMs) * 1000) : null;
    results.push({
      label: spec.label,
      rows: spec.rows,
      pageToReadyMs,
      firstFrameMs: Math.round(firstFrameMs),
      createMs: Math.round(before.createMs),
      heapAfterRenderMB: heapAfterRender,
      heapAfterScrollMB: heapAfterScroll,
      scrollFrames: frames.frames,
      scrollElapsedMs: Math.round(frames.elapsedMs ?? 0),
      scrollFps: fps,
      modes: before.modes,
      customScrollbar: before.customScrollbar,
      swapWaitMs,
      contentHeight: before.contentHeight,
      viewportScrollTopAfter: after.viewportScrollTop,
      scrollPositionAfter: Math.round(after.scrollPosition),
      rowsInDom: before.rowsInDom,
    });
    console.log("CASE " + JSON.stringify(results.at(-1)));
    await tab.close();
  }
  console.log(
    "SUMMARY " +
      JSON.stringify({
        results,
        cpu: os.cpus()[0]?.model,
        cores: os.cpus().length,
        ramGB: Math.round(os.totalmem() / 1024 ** 3),
        chrome: await browser.version(),
      }),
  );
} finally {
  await browser.close();
  server.stop(true);
}
