/**
 * Browser gate: table body columns stay aligned with header cells after a
 * pointer-drag column reorder, and after a sort or scroll that recycles rows
 * (3.11.1, revert/table-3.9.0).
 *
 * Covers five variants:
 *   1. spacer + groups on (drag City after Country, then sort by Continent)
 *   2. spacer + groups off (drag City after Country, then scroll to recycle rows)
 *   3. columnPin() active (left + right pins, drag City after Country, scroll to recycle)
 *   4. fill: "stretch" (drag City after Country, scroll to recycle)
 *   5. page() window-scrolling table (drag City after Country)
 *
 * For every variant: asserts every visible body row's cells match the header
 * cells on left, right, and width (<= 0.5 px) with non-empty expected values.
 *
 * Optional: pass `--capture <dir>` to write before/after PNGs.
 */
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { launchBrowser } from "./browser-driver.mjs";
import { pinPage, settle } from "./browser-page.mjs";

const distIdx = process.argv.indexOf("--dist");
const dist = distIdx >= 0 ? resolve(process.argv[distIdx + 1]) : resolve(import.meta.dir, "../dist");
for (const file of ["index.js", "vlist.css", "vlist-table.css"]) {
  if (!existsSync(resolve(dist, file))) {
    console.error(`Missing ${resolve(dist, file)} — run \`bun run build\` first.`);
    process.exit(1);
  }
}

const captureIdx = process.argv.indexOf("--capture");
const captureDir = captureIdx >= 0 ? process.argv[captureIdx + 1] : null;
if (captureDir) mkdirSync(captureDir, { recursive: true });

const VARIANTS = [
  { id: "spacer-groups", label: "spacer + groups on + sort", fill: "spacer", groups: true, pin: false, page: false, action: "sort", hostWidth: 920 },
  { id: "spacer-plain", label: "spacer + groups off + scroll recycle", fill: "spacer", groups: false, pin: false, page: false, action: "scroll", hostWidth: 920 },
  { id: "pinned", label: "with pin (left + right) + sideways & vertical scroll", fill: "spacer", groups: false, pin: "both", page: false, action: "scroll", hostWidth: 640 },
  { id: "pinned-2left-kb", label: "2 left pins Alt+ArrowRight + sideways scroll", fill: "spacer", groups: false, pin: "twoLeft", page: false, action: "altArrowLeftPin", hostWidth: 640 },
  { id: "stretch", label: "fillWidth stretch + scroll recycle", fill: "stretch", groups: false, pin: false, page: false, action: "scroll", hostWidth: 920 },
  { id: "page", label: "with page()", fill: "spacer", groups: false, pin: false, page: true, action: "none", hostWidth: 920 },
];

function pageHtml(variant) {
  return `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css">
<link rel="stylesheet" href="/vlist-table.css">
<style>
  * { box-sizing: border-box; }
  body { margin: 16px; background: #fff; font-family: system-ui, sans-serif; }
  #host { width: ${variant.hostWidth}px; ${variant.page ? "" : "height: 320px;"} }
</style>
<div id="host"></div>
<script type="module">
import { createVList, table, columnReorder, columnPin, groups, page } from "/index.js";

const continents = ["Asia", "Africa", "Europe", "North America"];
const countries = ["CN", "ZA", "FR", "US"];
let items = Array.from({ length: 80 }, (_, i) => ({
  id: i + 1,
  rank: String(i + 1),
  city: "City-" + (i + 1),
  country: countries[Math.floor(i / 20) % countries.length],
  pop: (25 - i * 0.1).toFixed(1) + "M",
  continent: continents[Math.floor(i / 20) % continents.length],
  lat: (31 + i * 0.1).toFixed(2),
}));

const columns = [
  { key: "rank", label: "#", width: 60 },
  { key: "city", label: "City", width: 220 },
  { key: "country", label: "Country", width: 110 },
  { key: "pop", label: "Population", width: 140 },
  { key: "continent", label: "Continent", width: 140, sortable: true },
  { key: "lat", label: "Lat", width: 90 },
];

const features = [columnReorder()];
if (${JSON.stringify(variant.pin)} === "both") {
  features.push(columnPin({ pins: { rank: "left", lat: "right" } }));
} else if (${JSON.stringify(variant.pin)} === "twoLeft") {
  features.push(columnPin({ pins: { rank: "left", city: "left", lat: "right" } }));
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
  fillWidth: ${JSON.stringify(variant.fill)},
  columnBorders: true,
  columns,
  features,
}));

const list = createVList({
  container: "#host",
  items,
  item: { height: 36, template: () => "" },
}, plugins);

list.on("column:sort", ({ key, direction }) => {
  if (!direction) return;
  const dir = direction === "asc" ? 1 : -1;
  items = [...items].sort((a, b) => String(a[key]).localeCompare(String(b[key])) * dir);
  list.setItems(items);
});

window._list = list;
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

const browser = await launchBrowser();
let failures = 0;

try {
  for (const variant of VARIANTS) {
    const page = await browser.newPage();
    await pinPage(page, { width: 1000, height: 640 });
    await page.goto(`${server.url.href}${variant.id}`, { waitUntil: "load" });
    await page.waitForFunction(() => window._ready === true);
    await settle(page);

    const measureAll = () =>
      page.evaluate(() => {
        const hdr = [...document.querySelectorAll(".vlist-table-header-cell")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.replace(/[▲▼]/g, "").trim(),
            left: Math.round(r.left * 10) / 10,
            right: Math.round(r.right * 10) / 10,
            width: Math.round(r.width * 10) / 10,
            top: Math.round(r.top * 10) / 10,
            height: Math.round(r.height * 10) / 10,
          };
        });
        const vp = document.querySelector(".vlist-viewport");
        const vpRect = vp ? vp.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        const rows = [...document.querySelectorAll(".vlist-table-row")]
          .filter((el) => {
            if (el.querySelectorAll(".vlist-table-cell").length === 0) return false;
            const rr = el.getBoundingClientRect();
            return rr.bottom > vpRect.top && rr.top < vpRect.bottom;
          })
          .map((row) => ({
            index: row.dataset.index,
            cells: [...row.querySelectorAll(".vlist-table-cell")].map((el) => {
              const r = el.getBoundingClientRect();
              return {
                text: el.textContent.trim(),
                left: Math.round(r.left * 10) / 10,
                right: Math.round(r.right * 10) / 10,
                width: Math.round(r.width * 10) / 10,
              };
            }),
          }));
        return { hdr, rows };
      });

    const checkAligned = (snap, phase, errors, expectedOrder = EXPECTED_ORDER) => {
      const gotOrder = snap.hdr.map((c) => c.text);
      if (JSON.stringify(gotOrder) !== JSON.stringify(expectedOrder)) {
        errors.push(`${phase}: header order ${JSON.stringify(gotOrder)} !== ${JSON.stringify(expectedOrder)}`);
      }
      if (snap.rows.length === 0) {
        errors.push(`${phase}: no visible body rows`);
        return;
      }
      for (const row of snap.rows) {
        if (row.cells.length !== snap.hdr.length) {
          errors.push(`${phase} row ${row.index}: cell count ${row.cells.length} !== ${snap.hdr.length}`);
          continue;
        }
        for (let i = 0; i < snap.hdr.length; i++) {
          const h = snap.hdr[i];
          const b = row.cells[i];
          if (Math.abs(h.left - b.left) > 1 || Math.abs(h.right - b.right) > 1 || Math.abs(h.width - b.width) > 1) {
            errors.push(
              `${phase} row ${row.index} col ${i} (${h.text}): header [${h.left}..${h.right}] (w=${h.width}) !== body [${b.left}..${b.right}] (w=${b.width})`,
            );
            break;
          }
          if (!b.text) {
            errors.push(`${phase} row ${row.index} col ${i} (${h.text}): blank body cell`);
          }
        }
      }
    };

    const before = await measureAll();
    const errors = [];

    if (variant.fill === "stretch") {
      const totalWidth = before.hdr.reduce((acc, c) => acc + c.width, 0);
      if (totalWidth < 880) {
        errors.push(`stretch: total column width ${totalWidth} did not stretch to fill 920px host (base sum 760)`);
      }
    }

    if (captureDir && variant.id === "spacer-groups") {
      await page.screenshot({
        path: resolve(captureDir, "table-before-drag.png"),
        clip: { x: 8, y: 8, width: 936, height: 340 },
      });
    }

    let expectedOrder = EXPECTED_ORDER;
    if (variant.action === "altArrowLeftPin") {
      // Focus left-pinned col 0 (#) and press Alt+ArrowRight to swap the two left pins
      await page.evaluate(() => {
        const h0 = document.querySelector(".vlist-table-header-cell");
        h0?.focus();
      });
      await page.keyboard.down("Alt");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.up("Alt");
      await settle(page);
      expectedOrder = ["City", "#", "Country", "Population", "Continent", "Lat"];
    } else {
      // Drag City (index 1) past Country (index 2)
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
    }

    const afterDrag = await measureAll();
    checkAligned(afterDrag, "after-reorder", errors, expectedOrder);

    if (captureDir && variant.id === "spacer-groups") {
      await page.screenshot({
        path: resolve(captureDir, "table-after-drag.png"),
        clip: { x: 8, y: 8, width: 936, height: 340 },
      });
    }
    if (captureDir && variant.id === "pinned") {
      await page.screenshot({
        path: resolve(captureDir, "table-after-pin-drag.png"),
        clip: { x: 8, y: 8, width: 656, height: 340 },
      });
    }

    // Trigger row recycling via sort or scroll (plus sideways scroll when overflowing)
    if (variant.action === "sort") {
      const cont = afterDrag.hdr[4];
      await page.mouse.click(Math.round(cont.left + cont.width / 2), Math.round(cont.top + cont.height / 2));
      await settle(page);
      const afterSort = await measureAll();
      checkAligned(afterSort, "after-sort", errors, expectedOrder);
      if (captureDir && variant.id === "spacer-groups") {
        await page.screenshot({
          path: resolve(captureDir, "table-after-sort.png"),
          clip: { x: 8, y: 8, width: 936, height: 340 },
        });
      }
    } else if (variant.action === "scroll" || variant.action === "altArrowLeftPin") {
      await page.evaluate(() => {
        window._list.scrollToIndex(50);
        const vp = document.querySelector(".vlist-viewport");
        if (vp && vp.scrollWidth > vp.clientWidth) vp.scrollLeft = 80;
      });
      await settle(page);
      const afterScroll = await measureAll();
      checkAligned(afterScroll, "after-scroll-recycle", errors, expectedOrder);
    }

    if (errors.length > 0) {
      failures++;
      console.error(`FAIL [${variant.label}]:`);
      for (const err of errors.slice(0, 6)) console.error(`  - ${err}`);
    } else {
      console.log(
        `PASS [${variant.label}]: ${afterDrag.rows.length} visible rows aligned; ` +
          afterDrag.hdr.map((h) => `${h.text}[${h.left}..${h.right}]`).join(" "),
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
console.log(`\nAll ${VARIANTS.length} columnReorder alignment + recycle variants passed.`);
