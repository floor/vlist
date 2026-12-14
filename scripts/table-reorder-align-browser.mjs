/**
 * Browser gate: table body columns stay aligned with header cells after a
 * pointer-drag column reorder (3.11.1).
 *
 * Covers five variants:
 *   1. spacer + groups on (the reported Data Table configuration)
 *   2. spacer + groups off
 *   3. columnPin() active (left + right pins, dragging unpinned City past Country)
 *   4. fill: "stretch"
 *   5. page() window-scrolling table
 *
 * For every variant: drags the City header cell past Country with real pointer
 * events, then asserts every header cell and body cell matches on left, right,
 * and width (<= 0.5 px), with expected non-empty cell text in every column.
 *
 * Optional: pass `--capture <dir>` to write before/after PNGs for variant 1.
 */
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { launchBrowser } from "./browser-driver.mjs";
import { pinPage, settle } from "./browser-page.mjs";

const dist = resolve(import.meta.dir, "../dist");
for (const file of ["index.js", "vlist.css", "vlist-table.css"]) {
  if (!existsSync(resolve(dist, file))) {
    console.error(`Missing dist/${file} — run \`bun run build\` first.`);
    process.exit(1);
  }
}

const captureIdx = process.argv.indexOf("--capture");
const captureDir = captureIdx >= 0 ? process.argv[captureIdx + 1] : null;
if (captureDir) mkdirSync(captureDir, { recursive: true });

const VARIANTS = [
  { id: "spacer-groups", label: "spacer + groups on", fill: "spacer", groups: true, pin: false, page: false },
  { id: "spacer-plain", label: "spacer + groups off", fill: "spacer", groups: false, pin: false, page: false },
  { id: "pinned", label: "with pin (left + right)", fill: "spacer", groups: false, pin: true, page: false },
  { id: "stretch", label: "fill stretch", fill: "stretch", groups: false, pin: false, page: false },
  { id: "page", label: "with page()", fill: "spacer", groups: false, pin: false, page: true },
];

function pageHtml(variant) {
  return `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css">
<link rel="stylesheet" href="/vlist-table.css">
<style>
  * { box-sizing: border-box; }
  body { margin: 16px; background: #fff; font-family: system-ui, sans-serif; }
  #host { width: 920px; ${variant.page ? "" : "height: 360px;"} }
</style>
<div id="host"></div>
<script type="module">
import { createVList, table, columnReorder, columnPin, groups, page } from "/index.js";

const items = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1,
  rank: String(i + 1),
  city: "City-" + (i + 1),
  country: i < 15 ? "CN" : "US",
  pop: (25 - i * 0.2).toFixed(1) + "M",
  continent: i < 15 ? "Asia" : "North America",
  lat: (31 + i * 0.1).toFixed(2),
}));

const columns = [
  { key: "rank", label: "#", width: 60 },
  { key: "city", label: "City", width: 220 },
  { key: "country", label: "Country", width: 110 },
  { key: "pop", label: "Population", width: 140 },
  { key: "continent", label: "Continent", width: 140 },
  { key: "lat", label: "Lat", width: 90 },
];

const features = [columnReorder()];
if (${variant.pin}) {
  features.push(columnPin({ pins: { rank: "left", lat: "right" } }));
}

const plugins = [];
if (${variant.page}) {
  plugins.push(page());
}
if (${variant.groups}) {
  plugins.push(groups({
    getGroupForIndex: (i) => items[i].country,
    headerHeight: 32,
    headerTemplate: (k) => '<div style="padding:0 12px;font-weight:600">' + k + '</div>',
  }));
}
plugins.push(table({
  rowHeight: 36,
  headerHeight: 40,
  fill: ${JSON.stringify(variant.fill)},
  columnBorders: true,
  columns,
  features,
}));

window._list = createVList({
  container: "#host",
  items,
  item: { height: 36, template: () => "" },
}, plugins);
window._ready = true;
</script>`;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    const variant = VARIANTS.find((v) => `/${v.id}` === path);
    if (variant) {
      return new Response(pageHtml(variant), { headers: { "Content-Type": "text/html" } });
    }
    if (["/index.js", "/vlist.css", "/vlist-table.css"].includes(path)) {
      return new Response(Bun.file(resolve(dist, path.slice(1))));
    }
    return new Response("", { status: 404 });
  },
});

const EXPECTED_ORDER = ["#", "Country", "City", "Population", "Continent", "Lat"];
const EXPECTED_ROW0 = ["1", "CN", "City-1", "25.0M", "Asia", "31.00"];

const browser = await launchBrowser();
let failures = 0;

try {
  for (const variant of VARIANTS) {
    const page = await browser.newPage();
    await pinPage(page, { width: 1000, height: 640 });
    await page.goto(`${server.url.href}${variant.id}`, { waitUntil: "load" });
    await page.waitForFunction(() => window._ready === true);
    await settle(page);

    const measure = () =>
      page.evaluate(() => {
        const hdr = [...document.querySelectorAll(".vlist-table-header-cell")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            left: Math.round(r.left * 10) / 10,
            right: Math.round(r.right * 10) / 10,
            width: Math.round(r.width * 10) / 10,
            top: Math.round(r.top * 10) / 10,
            height: Math.round(r.height * 10) / 10,
          };
        });
        const row = [...document.querySelectorAll(".vlist-table-row")].find(
          (el) => el.querySelectorAll(".vlist-table-cell").length > 0,
        );
        const body = row
          ? [...row.querySelectorAll(".vlist-table-cell")].map((el) => {
              const r = el.getBoundingClientRect();
              return {
                text: el.textContent.trim(),
                left: Math.round(r.left * 10) / 10,
                right: Math.round(r.right * 10) / 10,
                width: Math.round(r.width * 10) / 10,
              };
            })
          : [];
        return { hdr, body };
      });

    const before = await measure();
    if (captureDir && variant.id === "spacer-groups") {
      await page.screenshot({
        path: resolve(captureDir, "table-reorder-before.png"),
        clip: { x: 8, y: 8, width: 936, height: 376 },
      });
    }

    // Drag City (index 1) past Country (index 2) with real pointer events
    const city = before.hdr[1];
    const country = before.hdr[2];
    const y = Math.round(city.top + city.height / 2);
    const startX = Math.round(city.left + city.width / 2);
    const endX = Math.round(country.right - 10);

    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX + 16, y, { steps: 3 });
    await page.mouse.move(endX, y, { steps: 10 });
    await page.mouse.up();
    await settle(page);

    const after = await measure();
    if (captureDir && variant.id === "spacer-groups") {
      await page.screenshot({
        path: resolve(captureDir, "table-reorder-after.png"),
        clip: { x: 8, y: 8, width: 936, height: 376 },
      });
    }

    const errors = [];
    const gotOrder = after.hdr.map((c) => c.text);
    if (JSON.stringify(gotOrder) !== JSON.stringify(EXPECTED_ORDER)) {
      errors.push(`header order ${JSON.stringify(gotOrder)} !== ${JSON.stringify(EXPECTED_ORDER)}`);
    }
    if (after.body.length !== after.hdr.length) {
      errors.push(`body cell count ${after.body.length} !== header cell count ${after.hdr.length}`);
    } else {
      for (let i = 0; i < after.hdr.length; i++) {
        const h = after.hdr[i];
        const b = after.body[i];
        if (Math.abs(h.left - b.left) > 0.5 || Math.abs(h.right - b.right) > 0.5 || Math.abs(h.width - b.width) > 0.5) {
          errors.push(
            `col ${i} (${h.text}): header [${h.left}..${h.right}] (w=${h.width}) !== body [${b.left}..${b.right}] (w=${b.width})`,
          );
        }
        if (b.text !== EXPECTED_ROW0[i]) {
          errors.push(`col ${i} (${h.text}): body text ${JSON.stringify(b.text)} !== ${JSON.stringify(EXPECTED_ROW0[i])}`);
        }
      }
    }

    if (errors.length > 0) {
      failures++;
      console.error(`FAIL [${variant.label}]:`);
      for (const err of errors) console.error(`  - ${err}`);
    } else {
      console.log(
        `PASS [${variant.label}]: ` +
          after.hdr.map((h, i) => `${h.text}=${after.body[i].text}[${h.left}..${h.right}]`).join(" "),
      );
    }

    await page.close();
  }
} finally {
  await browser.close();
  server.stop(true);
}

if (failures > 0) {
  console.error(`\n${failures}/${VARIANTS.length} variants failed.`);
  process.exit(1);
}
console.log(`\nAll ${VARIANTS.length} columnReorder alignment variants passed.`);
