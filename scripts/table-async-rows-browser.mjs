/** Rows that arrive after setup are not a resize (#577).
 *
 * An empty table, then setItems(1000), then viewport scrollLeft 120.
 * Overlay scrollbars (gutter 0, thumb painted): a plain table, and the same
 * on page() with the name column pinned. The header's scroll range and the
 * painted edge of column B (past the pinned name column) are read after the
 * rows exist. Build first. `test:browser` runs this script.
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
  html, body { margin: 0; }
  #host { width: 800px; --vlist-border: #d1d5db; }
  body.plain #host { height: 360px; }
</style>
<div id="host"></div>
<script type="module">
import { createVList, page, table, columnPin } from "/index.js";
const mode = new URLSearchParams(location.search).get("mode");
if (mode === "plain") document.body.classList.add("plain");
const columns = [
  { key: "name", label: "Name", width: 400 },
  { key: "a", label: "A", width: 400 },
  { key: "b", label: "B", width: 300 },
  { key: "c", label: "C", width: 300 },
];
const rows = Array.from({ length: 1000 }, (_, id) => ({
  id, name: "Name " + id, a: "A " + id, b: "B " + id, c: "C " + id,
}));
const features = mode === "page" ? [columnPin({ pins: { name: "left" } })] : [];
const plugins = [table({
  rowHeight: 32,
  headerHeight: 36,
  columns,
  features,
  columnBorders: true,
})];
if (mode === "page") plugins.push(page());
const list = createVList({
  container: "#host",
  items: [],
  item: { height: 32, template: (row) => "<span>" + row.name + "</span>" },
}, plugins);
window.fill = () => list.setItems(rows);
window.scrollViewport = (x) => {
  document.querySelector("#host .vlist-viewport").scrollLeft = x;
};
window.measure = () => {
  const root = document.querySelector("#host .vlist");
  const viewport = root.querySelector(".vlist-viewport");
  const headerCells = [...root.querySelectorAll(".vlist-table-header-cell")];
  const row = root.querySelector(".vlist-table-row");
  const bodyCells = row ? [...row.querySelectorAll(".vlist-table-cell")] : [];
  const headerCell = headerCells[2];
  const bodyCell = bodyCells[2];
  if (headerCell) headerCell.style.background = "#e6194b";
  if (bodyCell) bodyCell.style.background = "#e6194b";
  const headerBox = headerCell ? headerCell.getBoundingClientRect() : null;
  const bodyBox = bodyCell ? bodyCell.getBoundingClientRect() : null;
  return {
    max: root.style.getPropertyValue("--vlist-table-max-x"),
    gutter: root.style.getPropertyValue("--vlist-table-gutter"),
    scrollWidth: viewport.scrollWidth,
    clientWidth: viewport.clientWidth,
    scrollLeft: viewport.scrollLeft,
    native: viewport.offsetWidth - viewport.clientWidth,
    rows: root.querySelectorAll(".vlist-table-row").length,
    pinned: root.classList.contains("vlist--table-pinned"),
    pageMode: root.classList.contains("vlist--page"),
    overflowX: getComputedStyle(viewport).overflowX,
    headerLeft: headerBox ? Math.round(headerBox.left) : null,
    bodyLeft: bodyBox ? Math.round(bodyBox.left) : null,
  };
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
    const header = [...host.querySelectorAll(".vlist-table-header-cell")][2];
    const row = host.querySelector(".vlist-table-row");
    const body = [...row.querySelectorAll(".vlist-table-cell")][2];
    const headerBox = header.getBoundingClientRect();
    const bodyBox = body.getBoundingClientRect();
    const top = Math.min(headerBox.top, bodyBox.top);
    const bottom = Math.max(headerBox.bottom, bodyBox.bottom);
    return {
      x: hostBox.left,
      y: top,
      width: hostBox.width,
      height: bottom - top,
      headerY: headerBox.top - top + headerBox.height / 2,
      rowY: bodyBox.top - top + bodyBox.height / 2,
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
      for (let x = 0; x < canvas.width; x++) {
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

async function runCase(browser, mode) {
  const page = await browser.newPage();
  await pinPage(page, { width: 900, height: 700 });
  await page.goto(server.url.href + "?mode=" + mode, { waitUntil: "load" });
  await page.waitForFunction(() => window.ready);
  await settle(page);
  const empty = await page.evaluate(() => window.measure());
  await page.evaluate(() => window.fill());
  await settle(page);
  await page.evaluate(() => window.scrollViewport(120));
  await settle(page);
  const after = await page.evaluate(() => window.measure());
  const paint = await paintedEdge(page);
  await page.close();
  return { mode, empty, after, paint };
}

const chrome = chromeBinary();
console.log("CHROME", chrome);
const browser = await launchBrowser({ scrollbars: "overlay", chrome });
let exitCode = 0;
try {
  console.log(await browser.version());
  const cases = [];
  for (const mode of ["plain", "page"]) cases.push(await runCase(browser, mode));
  console.log("PROOF", JSON.stringify(cases));
  for (const sample of cases) {
    const max = Number.parseFloat(sample.after.max);
    const range = sample.after.scrollWidth - sample.after.clientWidth;
    const rectDelta = sample.after.headerLeft === null || sample.after.bodyLeft === null
      ? null
      : Math.abs(sample.after.headerLeft - sample.after.bodyLeft);
    if (sample.after.scrollLeft !== 120) exitCode = 1;
    if (sample.after.rows < 1) exitCode = 1;
    if (!(max > 0) || Math.abs(max - range) > 1) exitCode = 1;
    // Hetzner Chrome 153 honours OverlayScrollbar and keeps a 0 gutter.
    // CI Chrome 158 still reserves a classic column once the rows overflow,
    // and the range has to include it. A zero column must stay a zero gutter.
    const gutter = Number.parseFloat(sample.after.gutter);
    const native = sample.after.native;
    if (native === 0 ? gutter !== 0 : Math.abs(gutter - native) > 1) exitCode = 1;
    if (rectDelta === null || rectDelta > 1) exitCode = 1;
    if (sample.paint.delta === null || sample.paint.delta > 1) exitCode = 1;
    if (sample.mode === "page" && sample.after.pinned !== true) exitCode = 1;
    if (sample.mode === "plain" && sample.after.pageMode !== false) exitCode = 1;
  }
  console.log(exitCode === 0 ? "PROOF_OK" : "PROOF_FAIL");
} finally {
  await browser.close();
  server.stop(true);
}
process.exit(exitCode);
