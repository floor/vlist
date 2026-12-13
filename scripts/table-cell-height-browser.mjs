/** A column border fills the row.
 *
 * A table row is also a .vlist-item, and that rule sets align-items: center.
 * Cells are in-flow flex items, so they used to shrink to their text and the
 * column border stopped short of the row. The row stretches them. The cell
 * still centres its own text.
 *
 * happy-dom applies no stylesheets and lays nothing out. This reads the
 * source sheets in Chromium, in the documented order (vlist.css, then
 * vlist-table.css). No build.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const driver = process.env.VLIST_BROWSER_DRIVER ?? resolve(import.meta.dir, "browser-driver.mjs");
const { launchBrowser } = await import(resolve(driver));
const root = resolve(import.meta.dir, "..");
const css =
  readFileSync(resolve(root, "src/styles/vlist.css"), "utf8") +
  "\n" +
  readFileSync(resolve(root, "src/styles/vlist-table.css"), "utf8");

const html = `<!doctype html><meta charset="utf-8"><style>${css}</style>
<div class="vlist vlist--table vlist--table-row-borders vlist--table-col-borders" style="position:relative;width:420px;height:120px">
  <div class="vlist-item vlist-table-row" style="height:36px;width:400px">
    <div class="vlist-table-cell" style="width:180px"><span>Name</span></div>
    <div class="vlist-table-cell" style="width:180px"><span>Email</span></div>
  </div>
</div>`;

const browser = await launchBrowser();
console.log(await browser.version());
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 400, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  const measured = await page.evaluate(() => {
    const row = document.querySelector(".vlist-table-row");
    const cell = row.querySelector(".vlist-table-cell");
    const text = cell.querySelector("span");
    const rowBox = row.getBoundingClientRect();
    const cellBox = cell.getBoundingClientRect();
    const textBox = text.getBoundingClientRect();
    return {
      rowAlign: getComputedStyle(row).alignItems,
      cellAlign: getComputedStyle(cell).alignItems,
      rowHeight: rowBox.height,
      rowClientHeight: row.clientHeight,
      cellHeight: cellBox.height,
      textMid: textBox.top + textBox.height / 2,
      cellMid: cellBox.top + cellBox.height / 2,
    };
  });
  assert.equal(measured.rowAlign, "stretch", `the row stretches its cells: ${JSON.stringify(measured)}`);
  assert.equal(measured.cellAlign, "center", `the cell keeps its text centred: ${JSON.stringify(measured)}`);
  assert.equal(
    measured.cellHeight,
    measured.rowClientHeight,
    `the cell fills the row's content box: ${JSON.stringify(measured)}`,
  );
  assert.ok(
    Math.abs(measured.textMid - measured.cellMid) < 1,
    `the text stays centred in the cell: ${JSON.stringify(measured)}`,
  );
  console.log(
    "PASS a column border fills the row and the text stays centred",
    JSON.stringify(measured),
  );
} finally {
  await browser.close();
}
