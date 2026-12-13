/** Classic gutter after setItems grows a short table (#577).
 *
 * The async-data case: three rows, no vertical bar, then a thousand rows
 * and the classic bar appears, then back to three. happy-dom has no
 * scrollbar. Build first. Run this file alone, with classic bars.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { findChrome, launchBrowser } from "./browser-driver.mjs";
import { pinPage, settle } from "./browser-page.mjs";

function findPlaywrightChrome() {
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root).filter((name) => name.startsWith("chromium")).sort();
  const tails = ["chrome-linux64/chrome", "chrome-linux/chrome"];
  for (let i = dirs.length - 1; i >= 0; i--) {
    for (const tail of tails) {
      const candidate = join(root, dirs[i], tail);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function chromeBinary() {
  try {
    return findChrome();
  } catch {
    const cached = findPlaywrightChrome();
    if (cached) return cached;
    throw new Error("Chrome not found on PATH or in the Playwright cache");
  }
}

const root = resolve(import.meta.dir, "../dist");
const html = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css"><link rel="stylesheet" href="/vlist-table.css">
<style>
  body { margin: 8px; }
  #host { width: 480px; height: 220px; --vlist-border: #e6194b; }
</style>
<div id="host"></div>
<script type="module">
import { createVList, table } from "/index.js";
const columns = [
  { key: "name", label: "Name", width: 180 },
  { key: "size", label: "Size", width: 160 },
];
const items = (n) => Array.from({ length: n }, (_, i) => ({
  id: i, name: "Item " + i, size: (i * 37) + " B",
}));
const list = createVList({
  container: "#host",
  items: items(3),
  item: { height: 32, template: (row) => "<span>" + row.name + "</span>" },
  scroll: { mode: "auto" },
}, [
  table({ rowHeight: 32, headerHeight: 32, columns, columnBorders: true, rowBorders: true }),
]);
window.setCount = (n) => list.setItems(items(n));
window.measure = () => {
  const root = document.querySelector("#host .vlist");
  const viewport = root.querySelector(".vlist-viewport");
  const header = root.querySelector(".vlist-table-header");
  const row = root.querySelector(".vlist-table-row");
  const headerBox = header.getBoundingClientRect();
  const viewportBox = viewport.getBoundingClientRect();
  const contentRight = viewportBox.left + viewport.clientWidth;
  return {
    gutter: root.style.getPropertyValue("--vlist-table-gutter"),
    native: viewport.offsetWidth - viewport.clientWidth,
    rootClient: root.clientWidth,
    viewportClient: viewport.clientWidth,
    scrollHeight: viewport.scrollHeight,
    clientHeight: viewport.clientHeight,
    headerRight: Math.round(headerBox.right),
    contentRight: Math.round(contentRight),
    headerVsContent: Math.round(headerBox.right - contentRight),
    rowTop: row ? Math.round(row.getBoundingClientRect().top) : null,
  };
};
window.classicBar = () => {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;left:0;top:-400px;width:80px;height:80px;overflow:scroll";
  const inner = document.createElement("div");
  inner.style.height = "200px";
  probe.appendChild(inner);
  document.body.appendChild(probe);
  const gutter = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return gutter;
};
window.ready = true;
</script>`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    if (["/index.js", "/vlist.css", "/vlist-table.css"].includes(path)) {
      return new Response(Bun.file(root + path));
    }
    return new Response("", { status: 404 });
  },
});

async function paintedEdge(page) {
  const bands = await page.evaluate(() => {
    const host = document.getElementById("host");
    const hostBox = host.getBoundingClientRect();
    const header = host.querySelector(".vlist-table-header");
    const row = host.querySelector(".vlist-table-row");
    const headerBox = header.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    return {
      x: hostBox.x,
      y: hostBox.y,
      width: hostBox.width,
      height: hostBox.height,
      headerY: headerBox.top - hostBox.top + headerBox.height / 2,
      rowY: rowBox.top - hostBox.top + rowBox.height / 2,
    };
  });
  const b64 = await page.screenshot({
    clip: {
      x: bands.x,
      y: bands.y,
      width: Math.ceil(bands.width),
      height: Math.ceil(bands.height),
    },
    encoding: "base64",
  });
  return page.evaluate(async (png, headerY, rowY) => {
    const img = new Image();
    img.src = "data:image/png;base64," + png;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const edge = (y) => {
      const line = Math.max(0, Math.min(canvas.height - 1, Math.round(y)));
      const data = ctx.getImageData(0, line, canvas.width, 1).data;
      // Pixel 0 is the list's own border, which is the same colour. The
      // column edge is the next red pixel in from that border.
      for (let x = 4; x < canvas.width; x++) {
        const i = x * 4;
        if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 140) return x;
      }
      return -1;
    };
    const header = edge(headerY);
    const row = edge(rowY);
    return {
      header,
      row,
      delta: header < 0 || row < 0 ? null : Math.abs(header - row),
    };
  }, b64, bands.headerY, bands.rowY);
}

async function readPhase(page, count) {
  await page.evaluate((n) => window.setCount(n), count);
  let sample = null;
  for (let i = 0; i < 20; i++) {
    await settle(page);
    sample = await page.evaluate(() => window.measure());
    const wantBar = count > 3;
    const hasBar = sample.native > 0;
    if (wantBar === hasBar) break;
  }
  const paint = await paintedEdge(page);
  return { count, ...sample, paint };
}

const chrome = chromeBinary();
console.log("CHROME", chrome);
const browser = await launchBrowser({ scrollbars: "classic", chrome });
let exitCode = 0;
try {
  console.log(await browser.version());
  const page = await browser.newPage();
  await pinPage(page, { width: 900, height: 700 });
  await page.goto(server.url.href, { waitUntil: "load" });
  await page.waitForFunction(() => window.ready);
  await settle(page);
  const classic = await page.evaluate(() => window.classicBar());
  console.log("CLASSIC_BAR", classic);
  const phases = [];
  for (const count of [3, 1000, 3]) phases.push(await readPhase(page, count));
  console.log("PROOF", JSON.stringify({ classic, phases }));
  const [few, many, back] = phases;
  const gutterPx = (sample) => Number.parseFloat(sample.gutter);
  if (!(classic >= 12 && classic <= 20)) exitCode = 1;
  if (gutterPx(few) !== 0 || few.native !== 0) exitCode = 1;
  if (few.paint.delta === null || few.paint.delta > 1) exitCode = 1;
  if (!(gutterPx(many) >= 12 && gutterPx(many) <= 20)) exitCode = 1;
  if (many.native !== gutterPx(many)) exitCode = 1;
  if (Math.abs(many.headerVsContent) > 1) exitCode = 1;
  if (many.paint.delta === null || many.paint.delta > 1) exitCode = 1;
  if (gutterPx(back) !== 0 || back.native !== 0) exitCode = 1;
  if (back.paint.delta === null || back.paint.delta > 1) exitCode = 1;
  console.log(exitCode === 0 ? "PROOF_OK" : "PROOF_FAIL");
} finally {
  await browser.close();
  server.stop(true);
}
process.exit(exitCode);
