/** Header bottom border under a pinned cell, in a border-box host (#577).
 *
 * vlist.io sets box-sizing: border-box. The row group's height is the header
 * height and it also has a 1px bottom border, so a pinned header cell can
 * paint over that border. Build first. Prints CROP and a PNG of the edge.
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

const dist = resolve(import.meta.dir, "../dist");
const html = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css"><link rel="stylesheet" href="/vlist-table.css">
<style>
  * { box-sizing: border-box; }
  body { margin: 8px; background: #fff; }
  #host { width: 640px; height: 320px; --vlist-border: #e6194b; --vlist-bg: #ffffff; }
</style>
<div id="host"></div>
<script type="module">
import { createVList, table, columnPin } from "/index.js";
const columns = [
  { key: "name", label: "Name", width: 160, pin: "left" },
  { key: "a", label: "Alpha", width: 220 },
  { key: "b", label: "Beta", width: 220 },
  { key: "actions", label: "Actions", width: 140, pin: "right" },
];
const items = Array.from({ length: 40 }, (_, i) => ({
  id: i, name: "City " + i, a: "a" + i, b: "b" + i, actions: "open",
}));
createVList({
  container: "#host",
  items,
  item: { height: 32, template: (row) => "<span>" + row.name + "</span>" },
  scroll: { mode: "auto" },
}, [
  table({
    rowHeight: 32,
    headerHeight: 36,
    columns,
    columnBorders: true,
    features: [columnPin({ pins: { name: "left", actions: "right" } })],
  }),
]);
window.ready = true;
</script>`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    if (["/index.js", "/vlist.css", "/vlist-table.css"].includes(path)) {
      return new Response(Bun.file(dist + path));
    }
    return new Response("", { status: 404 });
  },
});

const chrome = chromeBinary();
console.log("CHROME", chrome);
const browser = await launchBrowser({ scrollbars: "classic", chrome });
try {
  console.log(await browser.version());
  const page = await browser.newPage();
  await pinPage(page, { width: 900, height: 700 });
  await page.goto(server.url.href, { waitUntil: "load" });
  await page.waitForFunction(() => window.ready);
  await settle(page);
  const geom = await page.evaluate(() => {
    const root = document.querySelector("#host .vlist");
    const rowgroup = root.querySelector(".vlist-table-header-rowgroup");
    const header = root.querySelector(".vlist-table-header");
    const pin = root.querySelector(".vlist-table-header-cell--pin-left");
    const groupBox = rowgroup.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const pinBox = pin.getBoundingClientRect();
    return {
      boxSizing: getComputedStyle(rowgroup).boxSizing,
      headerMaxHeight: getComputedStyle(header).maxHeight,
      rowgroupHeight: Math.round(groupBox.height * 10) / 10,
      headerHeight: Math.round(headerBox.height * 10) / 10,
      pinBottom: Math.round(pinBox.bottom * 10) / 10,
      groupBottom: Math.round(groupBox.bottom * 10) / 10,
      cover: Math.round((pinBox.bottom - (groupBox.bottom - 1)) * 10) / 10,
      clip: {
        x: pinBox.left,
        y: groupBox.bottom - 8,
        width: Math.min(180, pinBox.width),
        height: 12,
      },
    };
  });
  const b64 = await page.screenshot({ clip: geom.clip, encoding: "base64" });
  const red = await page.evaluate(async (png) => {
    const img = new Image();
    img.src = "data:image/png;base64," + png;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 140) count++;
    }
    return { red: count, width: canvas.width, height: canvas.height };
  }, b64);
  const { clip, ...rest } = geom;
  console.log("CROP", JSON.stringify({ ...rest, ...red }));
  console.log("PNG", b64);
} finally {
  await browser.close();
  server.stop(true);
}
