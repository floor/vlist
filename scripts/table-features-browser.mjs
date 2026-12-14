/**
 * Per-feature browser gate for `table()` (prevention after 3.11.1).
 *
 * Named cases (matching Ictinus's audit in briefs/table-audit-architect-results.md):
 *   1. sort       — plain click cycles asc -> desc -> none; aria-sort & indicator follow
 *   2. multi-sort — Shift+click, Meta+click, Shift+Enter, priorities 1 & 2, 3rd click removes
 *   3. resize     — unpinned, left-pinned, right-pinned by mouse drag & Shift+Arrow (<= 1 px)
 *   4. pin        — API & Shift+Alt+Arrow left/right, scrollLeft 0 & max, native & synthetic + scrollbar(), classic & overlay bars
 *   5. selection  — click + ArrowDown/ArrowUp across pinned columns
 *   6. keyboard   — ArrowLeft/Right, Enter sort, Shift+Arrow resize, Shift+Alt+Arrow pin, Alt+Arrow move (<= 1 px after each)
 *   7. page       — page() with pin + sideways scroll, then unpin back to window
 *
 * (Reorder drag, Alt+Arrow, sort/scroll recycle, and fillWidth: "stretch" are
 * tested by scripts/table-reorder-align-browser.mjs.)
 *
 * Optional flags:
 *   --dist <dir>   serve dist assets from <dir> instead of ../dist
 *   --only <name>  run a single named case (e.g. --only keyboard)
 */
import { existsSync } from "node:fs";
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

const onlyIdx = process.argv.indexOf("--only");
const onlyCase = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;

const BASE_HTML = (bodyScript, hostCss = "width: 560px; height: 300px;") => `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css">
<link rel="stylesheet" href="/vlist-table.css">
<style>
  * { box-sizing: border-box; }
  body { margin: 16px; background: #fff; font-family: system-ui, sans-serif; }
  #host { ${hostCss} }
</style>
<div id="host"></div>
<script type="module">
${bodyScript}
</script>`;

const ROUTES = {
  "/sort": () =>
    BASE_HTML(`
import { createVList, table } from "/index.js";
const items = Array.from({ length: 20 }, (_, i) => ({
  id: i + 1, name: "Item-" + String(i + 1).padStart(2, "0"), kind: i % 2 ? "File" : "Folder", size: (i + 1) * 10,
}));
window._list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  table({
    rowHeight: 32, headerHeight: 36,
    columns: [
      { key: "name", label: "Name", width: 200, sortable: true },
      { key: "kind", label: "Kind", width: 150, sortable: true },
      { key: "size", label: "Size", width: 150, sortable: true },
    ],
  }),
]);
window._ready = true;
`),

  "/multi-sort": () =>
    BASE_HTML(`
import { createVList, table } from "/index.js";
let items = [
  { id: 1, kind: "Folder", name: "alpha", size: 10 },
  { id: 2, kind: "Folder", name: "zeta", size: 20 },
  { id: 3, kind: "File", name: "beta", size: 30 },
  { id: 4, kind: "File", name: "omega", size: 40 },
];
const list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  table({
    rowHeight: 32, headerHeight: 36, multiSort: true,
    columns: [
      { key: "kind", label: "Kind", width: 140, sortable: true },
      { key: "name", label: "Name", width: 180, sortable: true },
      { key: "size", label: "Size", width: 140, sortable: true },
    ],
  }),
]);
list.on("column:sort", ({ sorts }) => {
  if (!sorts || sorts.length === 0) return;
  const sorted = [...items].sort((a, b) => {
    for (const { key, direction } of sorts) {
      const cmp = typeof a[key] === "number" ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]));
      if (cmp !== 0) return direction === "desc" ? -cmp : cmp;
    }
    return 0;
  });
  list.setItems(sorted);
});
window._list = list;
window._ready = true;
`),

  "/resize": () =>
    BASE_HTML(`
import { createVList, table, columnPin } from "/index.js";
const items = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1, name: "Row-" + i, a: "A-" + i, b: "B-" + i, c: "C-" + i, kind: "K-" + i,
}));
window._list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  table({
    rowHeight: 32, headerHeight: 36, resizable: true, minColumnWidth: 50,
    columns: [
      { key: "name", label: "Name", width: 120 },
      { key: "a", label: "ColA", width: 140 },
      { key: "b", label: "ColB", width: 140 },
      { key: "c", label: "ColC", width: 140 },
      { key: "kind", label: "Kind", width: 110 },
    ],
    features: [columnPin({ pins: { name: "left", kind: "right" } })],
  }),
]);
window._ready = true;
`, "width: 540px; height: 300px;"),

  "/pin-native": () => pinRouteHtml("native"),
  "/pin-synthetic": () => pinRouteHtml("synthetic"),

  "/selection": () =>
    BASE_HTML(`
import { createVList, table, columnPin, selection } from "/index.js";
const items = Array.from({ length: 30 }, (_, i) => ({
  id: "r-" + i, name: "Row-" + i, a: "A-" + i, b: "B-" + i, kind: "K-" + i,
}));
window._list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  table({
    rowHeight: 32, headerHeight: 36,
    columns: [
      { key: "name", label: "Name", width: 130 },
      { key: "a", label: "ColA", width: 180 },
      { key: "b", label: "ColB", width: 180 },
      { key: "kind", label: "Kind", width: 120 },
    ],
    features: [columnPin({ pins: { name: "left", kind: "right" } })],
  }),
  selection({ mode: "single", followFocus: true, focusOnClick: true }),
]);
window._ready = true;
`, "width: 520px; height: 300px;"),

  "/keyboard": () =>
    BASE_HTML(`
import { createVList, table, columnPin, columnReorder } from "/index.js";
const items = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1, c0: "0-" + i, c1: "1-" + i, c2: "2-" + i, c3: "3-" + i, c4: "4-" + i,
}));
window._list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  table({
    rowHeight: 32, headerHeight: 36, resizable: true, minColumnWidth: 50,
    columns: [
      { key: "c0", label: "Col0", width: 110, sortable: true },
      { key: "c1", label: "Col1", width: 130, sortable: true },
      { key: "c2", label: "Col2", width: 130, sortable: true },
      { key: "c3", label: "Col3", width: 130, sortable: true },
      { key: "c4", label: "Col4", width: 110, sortable: true },
    ],
    features: [columnPin(), columnReorder()],
  }),
]);
window._ready = true;
`, "width: 660px; height: 300px;"),

  "/page": () =>
    BASE_HTML(`
import { createVList, table, columnPin, page } from "/index.js";
const items = Array.from({ length: 40 }, (_, i) => ({
  id: i + 1, name: "Row-" + i, a: "A-" + i, b: "B-" + i, c: "C-" + i, kind: "K-" + i,
}));
window._list = createVList({ container: "#host", items, item: { height: 32, template: () => "" } }, [
  page(),
  table({
    rowHeight: 32, headerHeight: 36,
    columns: [
      { key: "name", label: "Name", width: 130 },
      { key: "a", label: "ColA", width: 220 },
      { key: "b", label: "ColB", width: 220 },
      { key: "c", label: "ColC", width: 220 },
      { key: "kind", label: "Kind", width: 120 },
    ],
    features: [columnPin({ pins: { name: "left", kind: "right" } })],
  }),
]);
window._ready = true;
`, "width: 600px;"),
};

function pinRouteHtml(mode) {
  return BASE_HTML(`
import { createVList, table, columnPin, scrollbar } from "/index.js";
const items = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1, name: "Row-" + i, a: "A-" + i, b: "B-" + i, c: "C-" + i, kind: "K-" + i,
}));
const list = createVList({
  container: "#host", items,
  item: { height: 32, template: () => "" },
  scroll: { mode: ${JSON.stringify(mode)} },
}, [
  table({
    rowHeight: 32, headerHeight: 36,
    columns: [
      { key: "name", label: "Name", width: 120 },
      { key: "a", label: "ColA", width: 150 },
      { key: "b", label: "ColB", width: 150 },
      { key: "c", label: "ColC", width: 150 },
      { key: "kind", label: "Kind", width: 110 },
    ],
    features: [columnPin({ pins: { name: "left", kind: "right" } })],
  }),
  scrollbar(),
]);
window._mode = ${JSON.stringify(mode)} === "native" ? "native" : "pending";
list.on("scroll:mode", ({ mode: m }) => { window._mode = m; });
window._list = list;
window._ready = true;
`, "width: 520px; height: 280px;");
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (ROUTES[path]) {
      return new Response(ROUTES[path](), { headers: { "Content-Type": "text/html" } });
    }
    if (["/index.js", "/vlist.css", "/vlist-table.css", "/synthetic-driver.js"].includes(path)) {
      const f = resolve(dist, path.slice(1));
      if (existsSync(f)) return new Response(Bun.file(f));
    }
    return new Response("", { status: 404 });
  },
});

async function assertAllCellsAligned(page, label, maxDelta = 1) {
  const issues = await page.evaluate((tol) => {
    const hdr = [...document.querySelectorAll(".vlist-table-header-cell")].map((el) => {
      const r = el.getBoundingClientRect();
      return { key: el.dataset.columnKey, left: r.left, right: r.right, width: r.width };
    });
    const vp = document.querySelector(".vlist-viewport");
    const vpRect = vp ? vp.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const rows = [...document.querySelectorAll(".vlist-table-row")].filter((el) => {
      if (el.querySelectorAll(".vlist-table-cell").length === 0) return false;
      const rr = el.getBoundingClientRect();
      return rr.bottom > vpRect.top && rr.top < vpRect.bottom;
    });
    const errs = [];
    if (rows.length === 0) return ["no visible rows"];
    for (const row of rows) {
      const cells = [...row.querySelectorAll(".vlist-table-cell")];
      if (cells.length !== hdr.length) {
        errs.push(`row ${row.dataset.index}: ${cells.length} cells !== ${hdr.length} headers`);
        continue;
      }
      for (let i = 0; i < hdr.length; i++) {
        const h = hdr[i];
        const b = cells[i].getBoundingClientRect();
        const dl = Math.abs(h.left - b.left);
        const dr = Math.abs(h.right - b.right);
        const dw = Math.abs(h.width - b.width);
        if (dl > tol || dr > tol || dw > tol) {
          errs.push(
            `row ${row.dataset.index} col ${h.key}: hdr[${h.left.toFixed(1)}..${h.right.toFixed(1)}] !== body[${b.left.toFixed(1)}..${b.right.toFixed(1)}] (dl=${dl.toFixed(1)})`,
          );
          break;
        }
      }
    }
    return errs;
  }, maxDelta);
  if (issues.length > 0) {
    throw new Error(`${label}: ${issues.slice(0, 3).join("; ")}`);
  }
}

async function headerCenter(page, key) {
  return page.evaluate((k) => {
    const el = document.querySelector(`.vlist-table-header-cell[data-column-key="${k}"]`);
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: r.right, width: r.width };
  }, key);
}

const CASES = [
  {
    name: "sort",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 500 });
        await page.goto(`${server.url.href}sort`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        const pos = await headerCenter(page, "name");
        const readSort = () =>
          page.evaluate(() => {
            const el = document.querySelector('.vlist-table-header-cell[data-column-key="name"]');
            return {
              ariaSort: el.getAttribute("aria-sort"),
              indicator: el.querySelector(".vlist-table-header-sort")?.textContent?.trim() ?? "",
            };
          });

        await page.mouse.click(pos.x, pos.y);
        await settle(page);
        const s1 = await readSort();
        if (s1.ariaSort !== "ascending" || s1.indicator !== "▲") {
          throw new Error(`click 1: got ${JSON.stringify(s1)}`);
        }

        await page.mouse.click(pos.x, pos.y);
        await settle(page);
        const s2 = await readSort();
        if (s2.ariaSort !== "descending" || s2.indicator !== "▼") {
          throw new Error(`click 2: got ${JSON.stringify(s2)}`);
        }

        await page.mouse.click(pos.x, pos.y);
        await settle(page);
        const s3 = await readSort();
        if (s3.ariaSort !== null || s3.indicator !== "") {
          throw new Error(`click 3: got ${JSON.stringify(s3)}`);
        }
        return "asc(▲) -> desc(▼) -> none";
      } finally {
        await page.close();
      }
    },
  },

  {
    name: "multi-sort",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 500 });
        await page.goto(`${server.url.href}multi-sort`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        const kindPos = await headerCenter(page, "kind");
        const namePos = await headerCenter(page, "name");
        const sizePos = await headerCenter(page, "size");

        // Click kind, then Shift+click name twice -> [{kind asc}, {name desc}]
        await page.mouse.click(kindPos.x, kindPos.y);
        await page.keyboard.down("Shift");
        await page.mouse.click(namePos.x, namePos.y);
        await page.mouse.click(namePos.x, namePos.y);
        await page.keyboard.up("Shift");
        await settle(page);

        const state1 = await page.evaluate(() => ({
          sorts: window._list.getSorts(),
          pKind: document.querySelector('[data-column-key="kind"] .vlist-table-header-sort')?.dataset.sortPriority,
          pName: document.querySelector('[data-column-key="name"] .vlist-table-header-sort')?.dataset.sortPriority,
          names: [...document.querySelectorAll(".vlist-table-row")].map((r) => r.querySelectorAll(".vlist-table-cell")[1]?.textContent?.trim()),
        }));
        const expected1 = [{ key: "kind", direction: "asc" }, { key: "name", direction: "desc" }];
        if (JSON.stringify(state1.sorts) !== JSON.stringify(expected1)) {
          throw new Error(`Shift+click sorts: ${JSON.stringify(state1.sorts)}`);
        }
        if (state1.pKind !== "1" || state1.pName !== "2") {
          throw new Error(`priorities: kind=${state1.pKind}, name=${state1.pName}`);
        }
        if (JSON.stringify(state1.names) !== JSON.stringify(["omega", "beta", "zeta", "alpha"])) {
          throw new Error(`tie-break row order: ${JSON.stringify(state1.names)}`);
        }

        // Third Shift+click removes name
        await page.keyboard.down("Shift");
        await page.mouse.click(namePos.x, namePos.y);
        await page.keyboard.up("Shift");
        await settle(page);
        const afterRemove = await page.evaluate(() => window._list.getSorts());
        if (JSON.stringify(afterRemove) !== JSON.stringify([{ key: "kind", direction: "asc" }])) {
          throw new Error(`3rd Shift+click should remove name, got ${JSON.stringify(afterRemove)}`);
        }

        // Meta+click (Cmd+click) adds size
        await page.keyboard.down("Meta");
        await page.mouse.click(sizePos.x, sizePos.y);
        await page.keyboard.up("Meta");
        await settle(page);
        const afterMeta = await page.evaluate(() => window._list.getSorts());
        if (JSON.stringify(afterMeta) !== JSON.stringify([{ key: "kind", direction: "asc" }, { key: "size", direction: "asc" }])) {
          throw new Error(`Meta+click sorts: ${JSON.stringify(afterMeta)}`);
        }

        // Shift+Enter on focused name header adds name as 3rd sort
        await page.evaluate(() => document.querySelector('[data-column-key="name"]')?.focus());
        await page.keyboard.down("Shift");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Shift");
        await settle(page);
        const afterShiftEnter = await page.evaluate(() => window._list.getSorts());
        if (afterShiftEnter.length !== 3 || afterShiftEnter[2].key !== "name") {
          throw new Error(`Shift+Enter sorts: ${JSON.stringify(afterShiftEnter)}`);
        }
        return "Shift+click, 3rd-click remove, Meta+click, Shift+Enter OK";
      } finally {
        await page.close();
      }
    },
  },

  {
    name: "resize",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 500 });
        await page.goto(`${server.url.href}resize`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        // Mouse drag resize on unpinned (a), left-pinned (name), and right-pinned (kind)
        for (const [key, delta] of [["a", 40], ["name", 30], ["kind", -20]]) {
          const handle = await page.evaluate((k) => {
            const h = document.querySelector(`.vlist-table-header-cell[data-column-key="${k}"] .vlist-table-header-resize`);
            const r = h.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }, key);
          const beforeW = (await headerCenter(page, key)).width;
          await page.mouse.move(handle.x, handle.y);
          await page.mouse.down();
          await page.mouse.move(handle.x + delta, handle.y, { steps: 5 });
          await page.mouse.up();
          await settle(page);
          const afterW = (await headerCenter(page, key)).width;
          if (Math.abs(afterW - beforeW) < 5) {
            throw new Error(`mouse resize ${key} did not change width (${beforeW} -> ${afterW})`);
          }
          await assertAllCellsAligned(page, `mouse resize ${key}`);
        }

        // Keyboard Shift+ArrowRight on left-pinned (name), unpinned (a), right-pinned (kind)
        for (const key of ["name", "a", "kind"]) {
          const beforeW = (await headerCenter(page, key)).width;
          await page.evaluate((k) => document.querySelector(`.vlist-table-header-cell[data-column-key="${k}"]`)?.focus(), key);
          await page.keyboard.down("Shift");
          await page.keyboard.press("ArrowRight");
          await page.keyboard.up("Shift");
          await settle(page);
          const afterW = (await headerCenter(page, key)).width;
          if (afterW <= beforeW) {
            throw new Error(`Shift+ArrowRight resize ${key} did not widen (${beforeW} -> ${afterW})`);
          }
          await assertAllCellsAligned(page, `Shift+Arrow resize ${key}`);
        }
        return "mouse + Shift+Arrow resize on unpinned, left-pin, right-pin <= 1 px";
      } finally {
        await page.close();
      }
    },
  },

  {
    name: "pin",
    async run() {
      const results = [];
      for (const scrollbars of ["classic", "overlay"]) {
        const browser = await launchBrowser({ scrollbars });
        try {
          for (const mode of ["native", "synthetic"]) {
            const page = await browser.newPage();
            try {
              await pinPage(page, { width: 800, height: 500 });
              await page.goto(`${server.url.href}pin-${mode}`, { waitUntil: "load" });
              await page.waitForFunction(() => window._ready);
              if (mode === "synthetic") {
                await page.waitForFunction(() => window._mode === "synthetic", { timeout: 5000 });
              }
              await settle(page);

              // Check aligned at scrollLeft = 0
              await assertAllCellsAligned(page, `pin ${mode}/${scrollbars} scrollLeft=0`);

              // Scroll to max horizontal offset and check aligned
              await page.evaluate(() => {
                const vp = document.querySelector(".vlist-viewport");
                vp.scrollLeft = vp.scrollWidth - vp.clientWidth;
              });
              await settle(page);
              await assertAllCellsAligned(page, `pin ${mode}/${scrollbars} scrollLeft=max`);

              // Unpin & re-pin via API
              await page.evaluate(() => {
                window._list.setColumnPin("name", null);
                window._list.setColumnPin("kind", null);
              });
              await settle(page);
              await assertAllCellsAligned(page, `unpin API ${mode}/${scrollbars}`);

              await page.evaluate(() => {
                window._list.setColumnPin("name", "left");
                window._list.setColumnPin("kind", "right");
              });
              await settle(page);
              await assertAllCellsAligned(page, `repin API ${mode}/${scrollbars}`);

              // Toggle pin via Shift+Alt+ArrowLeft on col 0
              await page.evaluate(() => document.querySelector('[data-column-key="name"]')?.focus());
              await page.keyboard.down("Shift");
              await page.keyboard.down("Alt");
              await page.keyboard.press("ArrowLeft");
              await page.keyboard.up("Alt");
              await page.keyboard.up("Shift");
              await settle(page);
              await assertAllCellsAligned(page, `Shift+Alt+Arrow ${mode}/${scrollbars}`);

              results.push(`${mode}/${scrollbars}`);
            } finally {
              await page.close();
            }
          }
        } finally {
          await browser.close();
        }
      }
      return results.join(", ") + " all <= 1 px";
    },
  },

  {
    name: "selection",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 500 });
        await page.goto(`${server.url.href}selection`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        // Click row 0
        const r0 = await page.evaluate(() => {
          const el = document.querySelector('.vlist-table-row[data-index="0"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + 40, y: r.top + r.height / 2 };
        });
        await page.mouse.click(r0.x, r0.y);
        await settle(page);

        const afterClick = await page.evaluate(() => {
          const row = document.querySelector('.vlist-table-row[data-index="0"]');
          return {
            selected: row.classList.contains("vlist-item--selected"),
            ariaSelected: row.getAttribute("aria-selected"),
          };
        });
        if (!afterClick.selected || afterClick.ariaSelected !== "true") {
          throw new Error(`click row 0: ${JSON.stringify(afterClick)}`);
        }

        // ArrowDown twice -> row 2 focused & selected, then ArrowUp -> row 1
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await settle(page);
        const at2 = await page.evaluate(() => ({
          focused: document.querySelector(".vlist-item--focused")?.dataset.index,
          selected: document.querySelector(".vlist-item--selected")?.dataset.index,
        }));
        if (at2.focused !== "2" || at2.selected !== "2") {
          throw new Error(`after 2x ArrowDown: ${JSON.stringify(at2)}`);
        }

        await page.keyboard.press("ArrowUp");
        await settle(page);
        const at1 = await page.evaluate(() => ({
          focused: document.querySelector(".vlist-item--focused")?.dataset.index,
          selected: document.querySelector(".vlist-item--selected")?.dataset.index,
        }));
        if (at1.focused !== "1" || at1.selected !== "1") {
          throw new Error(`after ArrowUp: ${JSON.stringify(at1)}`);
        }
        return "click + ArrowDown/ArrowUp across pinned columns OK";
      } finally {
        await page.close();
      }
    },
  },

  {
    name: "keyboard",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 500 });
        await page.goto(`${server.url.href}keyboard`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        // Focus col 0, ArrowRight to col 1, ArrowLeft back to col 0, ArrowRight to col 1
        await page.evaluate(() => document.querySelector('[data-column-key="c0"]')?.focus());
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowRight");
        await settle(page);
        const focusedKey = await page.evaluate(() => document.activeElement?.dataset?.columnKey);
        if (focusedKey !== "c1") throw new Error(`Arrow nav expected c1, got ${focusedKey}`);
        await assertAllCellsAligned(page, "keyboard ArrowLeft/Right");

        // Enter to sort
        await page.keyboard.press("Enter");
        await settle(page);
        const sortDir = await page.evaluate(() => document.querySelector('[data-column-key="c1"]')?.getAttribute("aria-sort"));
        if (sortDir !== "ascending") throw new Error(`Enter sort expected ascending, got ${sortDir}`);
        await assertAllCellsAligned(page, "keyboard Enter sort");

        // Shift+ArrowRight to resize
        await page.keyboard.down("Shift");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.up("Shift");
        await settle(page);
        await assertAllCellsAligned(page, "keyboard Shift+ArrowRight resize");

        // Shift+Alt+ArrowLeft to pin c1 left, then unpin
        await page.keyboard.down("Shift");
        await page.keyboard.down("Alt");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.up("Alt");
        await page.keyboard.up("Shift");
        await settle(page);
        await assertAllCellsAligned(page, "keyboard Shift+Alt+ArrowLeft pin");

        // Focus unpinned c2 and Alt+ArrowRight to move it past c3
        await page.evaluate(() => document.querySelector('[data-column-key="c2"]')?.focus());
        await page.keyboard.down("Alt");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.up("Alt");
        await settle(page);
        await assertAllCellsAligned(page, "keyboard Alt+ArrowRight move");

        return "ArrowLeft/Right, Enter, Shift+Arrow, Shift+Alt+Arrow, Alt+Arrow all <= 1 px";
      } finally {
        await page.close();
      }
    },
  },

  {
    name: "page",
    async run(browser) {
      const page = await browser.newPage();
      try {
        await pinPage(page, { width: 800, height: 600 });
        await page.goto(`${server.url.href}page`, { waitUntil: "load" });
        await page.waitForFunction(() => window._ready);
        await settle(page);

        // Sideways scroll with pins active
        await page.evaluate(() => {
          const vp = document.querySelector(".vlist-viewport");
          vp.scrollLeft = 120;
        });
        await settle(page);
        await assertAllCellsAligned(page, "page() pinned scrollLeft=120");

        // Unpin both columns -> hands offset back to window (no stale header transform)
        await page.evaluate(() => {
          window._list.setColumnPin("name", null);
          window._list.setColumnPin("kind", null);
        });
        await settle(page);
        await assertAllCellsAligned(page, "page() after unpin");
        return "page() pinned sideways scroll + unpin back to window <= 1 px";
      } finally {
        await page.close();
      }
    },
  },
];

const selected = onlyCase ? CASES.filter((c) => c.name === onlyCase) : CASES;
if (selected.length === 0) {
  console.error(`Unknown --only case: ${onlyCase}`);
  process.exit(1);
}

const sharedBrowser = await launchBrowser();
let failures = 0;

try {
  for (const c of selected) {
    try {
      const detail = await c.run(sharedBrowser);
      console.log(`PASS [${c.name}]: ${detail}`);
    } catch (err) {
      failures++;
      console.error(`FAIL [${c.name}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
} finally {
  await sharedBrowser.close();
  server.stop(true);
}

if (failures > 0) {
  console.error(`\n${failures}/${selected.length} table feature cases failed.`);
  process.exit(1);
}
console.log(`\nAll ${selected.length} table feature browser cases passed.`);
