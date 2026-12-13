import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");

function rule(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = css.indexOf("}", start);
  return css.slice(start, end);
}

test("a table row stretches its cells to the row height", () => {
  const list = readFileSync(join(root, "src/styles/vlist.css"), "utf8");
  const table = readFileSync(join(root, "src/styles/vlist-table.css"), "utf8");

  // A row is also a .vlist-item. That rule centres flex items, and a cell is
  // an in-flow flex item, so a column border was only as tall as the text.
  // The two selectors have the same specificity. vlist/styles is loaded
  // before vlist/styles/table, so the table rule is the one that applies.
  expect(rule(list, ".vlist-item,\n.vlist-group-header {")).toContain("align-items: center");
  expect(rule(table, "\n.vlist-table-row {\n")).toContain("align-items: stretch");
  expect(rule(table, "\n.vlist-table-cell {\n")).toContain("align-items: center");
});
