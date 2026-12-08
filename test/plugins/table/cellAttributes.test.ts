/**
 * vlist — cellAttributes() feature tests
 *
 * - Opt-in: a plain table never decorates cells
 * - Mount: built-in cell classes stay, and the record's class and attributes land on the gridcell
 * - The callback receives the item, the column and the row index
 * - Pool recycling: a cell that takes another item drops the previous record
 * - Group headers and placeholder rows are skipped
 * - Selection and a column move do not re-run the callback; the record stays on that column's cell
 * - updateItem re-runs the callback and removes attributes the new record drops
 * - Reserved names: role, aria-colindex, style, and class-via-attrs stay with the table
 * - Pin, reorder and resize leave the record on the cell and the table's own classes in place
 */

import { registerDOM, unregisterDOM } from "../../helpers/dom";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { capturePrototypeGeometry } from "../../helpers/geometry";
import { createVList } from "../../../src/core/create";
import { table } from "../../../src/plugins/table/plugin";
import { cellAttributes } from "../../../src/index";
import { columnPin, type ColumnPinMethods } from "../../../src/plugins/table/pin";
import {
  columnReorder,
  type ColumnReorderMethods,
} from "../../../src/plugins/table/reorder";
import { selection, type SelectionMethods } from "../../../src/plugins/selection/plugin";
import { groups } from "../../../src/plugins/groups/plugin";
import { data } from "../../../src/plugins/data";
import type { TableFeature } from "../../../src/plugins/table/feature";
import type { TableMethods } from "../../../src/plugins/table/plugin";
import type { VList } from "../../../src/core/types";
import type { AdapterResponse, VListItem } from "../../../src/types";
import type { CellAttributes, TableColumn } from "../../../src/plugins/table/types";

let geometry: ReturnType<typeof capturePrototypeGeometry>;

beforeAll(() => {
  registerDOM();
  geometry = capturePrototypeGeometry();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    get() { return 300; },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    get() { return 400; },
    configurable: true,
  });
});
afterAll(() => {
  geometry.restore();
  unregisterDOM();
});
afterAll(() => geometry.assertRestored());

type RowItem = VListItem & {
  id: number | string;
  A: string;
  state?: "warn" | "ok" | undefined;
};

const makeItems = (count: number): RowItem[] =>
  Array.from({ length: count }, (_, i) => ({ id: i + 1, A: `A${i}` }));

const COLUMNS: TableColumn<RowItem>[] = [
  { key: "A", label: "A", width: 200 },
  { key: "id", label: "Id", width: 100, align: "right" },
];

const ROW_HEIGHT = 40;
const HEADER_HEIGHT = 40;

type CellTable = VList<RowItem> & TableMethods<RowItem> & SelectionMethods<RowItem>;

let activeContainer: HTMLElement | null = null;
let activeList: VList<RowItem> | null = null;

afterEach(() => {
  activeList?.destroy();
  activeList = null;
  activeContainer?.remove();
  activeContainer = null;
});

interface BuildOptions {
  items?: RowItem[];
  columns?: TableColumn<RowItem>[];
  features?: readonly TableFeature<RowItem>[];
  plugins?: Parameters<typeof createVList<RowItem>>[1];
  classPrefix?: string;
}

function build(opts: BuildOptions = {}): {
  list: CellTable;
  root: HTMLElement;
  viewport: HTMLElement;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  activeContainer = container;

  const items = opts.items ?? makeItems(30);
  const list = createVList<RowItem>(
    {
      container,
      items,
      ...(opts.classPrefix ? { classPrefix: opts.classPrefix } : {}),
      item: { height: ROW_HEIGHT, template: (item: RowItem) => item.A },
    },
    [
      table<RowItem>({
        columns: opts.columns ?? COLUMNS,
        rowHeight: ROW_HEIGHT,
        headerHeight: HEADER_HEIGHT,
        fillWidth: false,
        features: opts.features ?? [],
      }),
      ...(opts.plugins ?? []),
    ],
  );
  activeList = list;

  const root = container.querySelector<HTMLElement>(`.${opts.classPrefix ?? "vlist"}`)!;
  const viewport = container.querySelector<HTMLElement>(".vlist-viewport")!;
  return { list: list as CellTable, root, viewport };
}

const rowAt = (root: HTMLElement, index: number): HTMLElement | null =>
  root.querySelector<HTMLElement>(`.vlist-table-row[data-index="${index}"]`);

const cellsAt = (root: HTMLElement, index: number): HTMLElement[] => {
  const row = rowAt(root, index);
  if (!row) return [];
  return Array.from(row.querySelectorAll<HTMLElement>('[role="gridcell"]'));
};

const dataRows = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('.vlist-table-row[role="row"]'));

const headerRows = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('.vlist-table-row[role="presentation"]'));

/** The gridcell whose text is the column's own value. */
const cellFor = (row: HTMLElement, text: string): HTMLElement | undefined =>
  Array.from(row.querySelectorAll<HTMLElement>('[role="gridcell"]')).find(
    (cell) => cell.textContent === text,
  );

const markA = (item: RowItem, column: TableColumn<RowItem>): CellAttributes | void =>
  column.key === "A" && item.id === 2
    ? { class: "cell-warn", attrs: { "data-col": column.key, title: item.A } }
    : undefined;

describe("cellAttributes — mount", () => {
  it("adds the record's class beside the table's cell classes, and its attributes", () => {
    const { root } = build({ features: [cellAttributes(markA)] });

    const cells = cellsAt(root, 1);
    expect(cells).toHaveLength(2);
    const name = cells[0]!;
    expect(name.classList.contains("vlist-table-cell")).toBe(true);
    expect(name.classList.contains("cell-warn")).toBe(true);
    expect(name.getAttribute("data-col")).toBe("A");
    expect(name.getAttribute("title")).toBe("A1");
    expect(name.getAttribute("role")).toBe("gridcell");
    expect(name.getAttribute("aria-colindex")).toBe("1");

    const idCell = cells[1]!;
    expect(idCell.classList.contains("vlist-table-cell")).toBe(true);
    expect(idCell.classList.contains("vlist-table-cell--right")).toBe(true);
    expect(idCell.classList.contains("cell-warn")).toBe(false);
    expect(idCell.hasAttribute("data-col")).toBe(false);

    const plain = cellsAt(root, 0);
    expect(plain[0]!.classList.contains("cell-warn")).toBe(false);
    expect(plain[0]!.hasAttribute("data-col")).toBe(false);
  });

  it("passes the item, the column and the row index to the callback", () => {
    const seen: Array<[number | string, string, number]> = [];
    const { root } = build({
      features: [
        cellAttributes((item, column, rowIndex) => {
          seen.push([item.id, column.key, rowIndex]);
        }),
      ],
    });

    expect(cellsAt(root, 0)).toHaveLength(2);
    expect(seen).toContainEqual([1, "A", 0]);
    expect(seen).toContainEqual([1, "id", 0]);
    expect(seen).toContainEqual([2, "A", 1]);
  });

  it("does not decorate cells of a table without the feature", () => {
    const { root } = build();
    const cell = cellsAt(root, 1)[0]!;
    expect(cell.classList.contains("cell-warn")).toBe(false);
    expect(cell.hasAttribute("data-col")).toBe(false);
    expect(cell.textContent).toBe("A1");
  });
});

describe("cellAttributes — attribute values", () => {
  it("sets true to an empty value, numbers to their string, and null, undefined or false removes", () => {
    let clearing = false;
    const { list, root } = build({
      items: makeItems(3),
      features: [
        cellAttributes((item, column) => {
          if (column.key !== "A") return undefined;
          if (item.id === 1) return { attrs: { "data-flag": true, "data-count": 3 } };
          if (item.id !== 2) return undefined;
          return clearing
            ? {
                attrs: {
                  "data-keep": "k",
                  "data-null": null,
                  "data-undef": undefined,
                  "data-false": false,
                },
              }
            : {
                attrs: {
                  "data-keep": "k",
                  "data-null": "n",
                  "data-undef": "u",
                  "data-false": "f",
                },
              };
        }),
      ],
    });

    const first = cellsAt(root, 0)[0]!;
    expect(first.getAttribute("data-flag")).toBe("");
    expect(first.getAttribute("data-count")).toBe("3");

    const second = cellsAt(root, 1)[0]!;
    expect(second.getAttribute("data-keep")).toBe("k");
    expect(second.getAttribute("data-null")).toBe("n");
    expect(second.getAttribute("data-undef")).toBe("u");
    expect(second.getAttribute("data-false")).toBe("f");

    clearing = true;
    list.updateItem(2, { A: "changed" });
    const cleared = cellsAt(root, 1)[0]!;
    expect(cleared.getAttribute("data-keep")).toBe("k");
    expect(cleared.hasAttribute("data-null")).toBe(false);
    expect(cleared.hasAttribute("data-undef")).toBe(false);
    expect(cleared.hasAttribute("data-false")).toBe(false);
    expect(cleared.textContent).toBe("changed");
  });
});

describe("cellAttributes — optional record fields", () => {
  it("compiles the conditional class and attrs form, and the absent fields decorate nothing", () => {
    const items = makeItems(3);
    const fn = (item: RowItem, column: TableColumn<RowItem>): CellAttributes => ({
      class: column.key === "A" && item.id === 2 ? "cell-warn" : undefined,
      attrs:
        column.key === "A" && item.id === 2
          ? { "data-state": "warn", "data-flag": item.A === "A2" ? "x" : undefined }
          : undefined,
    });
    const { root } = build({ items, features: [cellAttributes(fn)] });

    const warn = cellsAt(root, 1)[0]!;
    expect(warn.classList.contains("cell-warn")).toBe(true);
    expect(warn.getAttribute("data-state")).toBe("warn");
    expect(warn.hasAttribute("data-flag")).toBe(false);

    const plain = cellsAt(root, 0)[0]!;
    expect(plain.classList.contains("cell-warn")).toBe(false);
    expect(plain.hasAttribute("data-state")).toBe(false);
  });
});

describe("cellAttributes — pool recycling", () => {
  it("drops the previous item's attributes when a pooled row takes another item", () => {
    const record = (item: RowItem, column: TableColumn<RowItem>): CellAttributes =>
      column.key !== "A"
        ? {}
        : Number(item.id) <= 60
          ? { attrs: { "data-low": String(item.id) } }
          : { attrs: { "data-high": String(item.id) } };
    const { root, viewport } = build({
      items: makeItems(200),
      features: [cellAttributes(record)],
    });

    const start = cellsAt(root, 5)[0]!;
    expect(start.getAttribute("data-low")).toBe("6");
    expect(start.hasAttribute("data-high")).toBe(false);

    viewport.scrollTop = 1200;
    viewport.dispatchEvent(new Event("scroll"));
    const reused = rowAt(root, 30)!;
    expect(reused).not.toBeNull();

    viewport.scrollTop = 2400;
    viewport.dispatchEvent(new Event("scroll"));
    viewport.scrollTop = 3600;
    viewport.dispatchEvent(new Event("scroll"));
    expect(reused.isConnected).toBe(true);
    expect(reused.getAttribute("data-index")).not.toBe("30");

    for (const row of dataRows(root)) {
      const id = Number(row.getAttribute("data-id"));
      const cell = cellFor(row, `A${id - 1}`)!;
      const low = id <= 60;
      expect(cell.getAttribute(low ? "data-low" : "data-high")).toBe(String(id));
      expect(cell.hasAttribute(low ? "data-high" : "data-low")).toBe(false);
    }

    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
    expect(cellsAt(root, 5)[0]!.getAttribute("data-low")).toBe("6");
  });
});

describe("cellAttributes — group headers", () => {
  const makeGroupedTable = (
    fn: (item: RowItem, column: TableColumn<RowItem>, rowIndex: number) => CellAttributes | void,
  ) => build({
    items: makeItems(30),
    features: [cellAttributes(fn)],
    plugins: [
      groups<RowItem>({
        getGroupForIndex: (index) => (index < 10 ? "A" : "B"),
        header: { height: HEADER_HEIGHT, template: (key) => `<span>${key}</span>` },
      }),
    ],
  });

  it("decorates data cells and never a group header", async () => {
    const seen: Array<number | string> = [];
    const { root } = makeGroupedTable((item, column) => {
      seen.push(item.id);
      return column.key === "A"
        ? { class: "cell-user", attrs: { "data-user": String(item.id) } }
        : undefined;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(headerRows(root).length).toBeGreaterThan(0);
    for (const header of headerRows(root)) {
      expect(header.querySelector('[role="gridcell"]')).toBeNull();
      expect(header.classList.contains("cell-user")).toBe(false);
      expect(header.hasAttribute("data-user")).toBe(false);
    }
    for (const row of dataRows(root)) {
      const cell = row.querySelector<HTMLElement>('[role="gridcell"]')!;
      expect(cell.classList.contains("cell-user")).toBe(true);
      expect(cell.getAttribute("data-user")).toBe(row.getAttribute("data-id"));
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((id) => typeof id === "number")).toBe(true);
  });
});

describe("cellAttributes — state changes", () => {
  it("keeps the user class through a selection flip without re-running the callback", () => {
    let calls = 0;
    const { list, root } = build({
      features: [
        cellAttributes((item, column) => {
          calls++;
          return column.key === "A" && item.id === 2
            ? { class: "cell-warn", attrs: { "data-state": "warn" } }
            : undefined;
        }),
      ],
      plugins: [selection<RowItem>()],
    });

    const cell = cellsAt(root, 1)[0]!;
    expect(cell.classList.contains("cell-warn")).toBe(true);
    const before = calls;

    list.select(2);
    const selected = cellsAt(root, 1)[0]!;
    expect(rowAt(root, 1)!.classList.contains("vlist-item--selected")).toBe(true);
    expect(selected.classList.contains("cell-warn")).toBe(true);
    expect(selected.getAttribute("data-state")).toBe("warn");
    expect(calls).toBe(before);

    list.deselect(2);
    expect(cellsAt(root, 1)[0]!.classList.contains("cell-warn")).toBe(true);
    expect(calls).toBe(before);
  });

  it("re-runs the callback on updateItem and removes attributes the new record drops", () => {
    let calls = 0;
    const items = makeItems(30);
    items[1]!.state = "warn";
    const { list, root } = build({
      items,
      features: [
        cellAttributes((item, column) => {
          calls++;
          if (column.key !== "A") return undefined;
          return item.state === "warn"
            ? { class: "cell-warn", attrs: { "data-state": "warn" } }
            : item.state === "ok"
              ? { attrs: { "data-state": "ok" } }
              : undefined;
        }),
      ],
    });

    const cell = cellsAt(root, 1)[0]!;
    expect(cell.classList.contains("cell-warn")).toBe(true);
    expect(cell.getAttribute("data-state")).toBe("warn");
    const before = calls;

    list.updateItem(2, { state: "ok" });
    const updated = cellsAt(root, 1)[0]!;
    expect(calls).toBeGreaterThan(before);
    expect(updated.classList.contains("cell-warn")).toBe(false);
    expect(updated.classList.contains("vlist-table-cell")).toBe(true);
    expect(updated.getAttribute("data-state")).toBe("ok");

    list.updateItem(2, { state: undefined });
    expect(cellsAt(root, 1)[0]!.hasAttribute("data-state")).toBe(false);
  });
});

describe("cellAttributes — reserved names", () => {
  it("never overrides role, aria-colindex, style, or class passed through attrs", () => {
    const { root } = build({
      features: [
        cellAttributes(() => ({
          attrs: {
            role: "article",
            "aria-colindex": "99",
            style: "color: red",
            class: "from-attr",
            "data-ok": "kept",
          },
        })),
      ],
    });

    const cell = cellsAt(root, 0)[0]!;
    expect(cell.getAttribute("role")).toBe("gridcell");
    expect(cell.getAttribute("aria-colindex")).toBe("1");
    expect(cell.style.color).toBe("");
    expect(cell.style.width).toBe("200px");
    expect(cell.classList.contains("from-attr")).toBe(false);
    expect(cell.classList.contains("vlist-table-cell")).toBe(true);
    expect(cell.getAttribute("data-ok")).toBe("kept");

    const aligned = cellsAt(root, 0)[1]!;
    expect(aligned.classList.contains("vlist-table-cell--right")).toBe(true);
    expect(aligned.getAttribute("aria-colindex")).toBe("2");
  });

  it("treats ROLE, Aria-Colindex, STYLE and CLASS as the reserved names", () => {
    const { root } = build({
      features: [
        cellAttributes(() => ({
          attrs: {
            ROLE: "article",
            "Aria-Colindex": "99",
            STYLE: "color: red",
            CLASS: "from-attr",
            "data-ok": "kept",
          },
        })),
      ],
    });

    const cell = cellsAt(root, 0)[0]!;
    expect(cell.getAttribute("role")).toBe("gridcell");
    expect(cell.getAttribute("aria-colindex")).toBe("1");
    expect(cell.style.color).toBe("");
    expect(cell.style.width).toBe("200px");
    expect(cell.classList.contains("from-attr")).toBe(false);
    expect(cell.classList.contains("vlist-table-cell")).toBe(true);
    expect(cell.getAttribute("data-ok")).toBe("kept");
  });

  it("keeps the value when a later record spells the same attribute in lower case", () => {
    let lower = false;
    const { list, root } = build({
      items: makeItems(2),
      features: [
        cellAttributes((item, column) => {
          if (column.key !== "A" || item.id !== 1) return undefined;
          return lower
            ? { attrs: { "data-status": "ok" } }
            : { attrs: { "DATA-status": "warn" } };
        }),
      ],
    });

    const cell = cellsAt(root, 0)[0]!;
    expect(cell.getAttribute("data-status")).toBe("warn");

    lower = true;
    list.updateItem(1, { A: "changed" });
    const updated = cellsAt(root, 0)[0]!;
    expect(updated.getAttribute("data-status")).toBe("ok");
    expect(updated.textContent).toBe("changed");
  });
});

describe("cellAttributes — placeholders", () => {
  it("gives a placeholder row nothing, then runs the callback once when the item loads", () => {
    const calls: Array<string | number> = [];
    const item1: RowItem = { id: 1, A: "A0" };
    const item2: RowItem = { id: 2, A: "A1" };
    const { list, root } = build({
      items: [item1, item2],
      features: [
        cellAttributes((item, column) => {
          if (column.key !== "A") return undefined;
          calls.push(item.id);
          return { class: "cell-user", attrs: { "data-owner": String(item.id) } };
        }),
      ],
    });

    const before = cellsAt(root, 1)[0]!;
    expect(before.classList.contains("cell-user")).toBe(true);
    expect(before.getAttribute("data-owner")).toBe("2");
    expect(calls).toEqual([1, 2]);

    list.setItems([item1, { id: "__placeholder_1", A: "loading" }]);
    const placeholder = cellsAt(root, 1)[0]!;
    expect(rowAt(root, 1)!.classList.contains("vlist-item--placeholder")).toBe(true);
    expect(placeholder.classList.contains("cell-user")).toBe(false);
    expect(placeholder.hasAttribute("data-owner")).toBe(false);
    expect(placeholder.classList.contains("vlist-table-cell")).toBe(true);
    expect(calls).toEqual([1, 2]);

    list.setItems([item1, { id: 3, A: "A2" }]);
    const loaded = cellsAt(root, 1)[0]!;
    expect(loaded.classList.contains("cell-user")).toBe(true);
    expect(loaded.getAttribute("data-owner")).toBe("3");
    expect(calls).toEqual([1, 2, 3]);
    expect(calls.filter((id) => id === 3)).toHaveLength(1);
  });
});

describe("cellAttributes — table-owned classes", () => {
  it("does not record the cell, alignment, or pin class from the callback", () => {
    let drop = false;
    const prefix = "app";
    const { list, root } = build({
      classPrefix: prefix,
      items: makeItems(2),
      features: [
        columnPin<RowItem>(),
        cellAttributes((item, column) => {
          if (column.key !== "id" || item.id !== 1 || drop) return undefined;
          return {
            class: `${prefix}-table-cell ${prefix}-table-cell--right ${prefix}-table-cell--pin-right cell-user`,
          };
        }),
      ],
    });

    (list as unknown as ColumnPinMethods).setColumnPin("id", "right");
    const row = root.querySelector<HTMLElement>('[data-index="0"]')!;
    const cell = Array.from(row.querySelectorAll<HTMLElement>('[role="gridcell"]'))
      .find((el) => el.textContent === "1")!;
    expect(cell.classList.contains("cell-user")).toBe(true);
    expect(cell.classList.contains(`${prefix}-table-cell`)).toBe(true);
    expect(cell.classList.contains(`${prefix}-table-cell--right`)).toBe(true);
    expect(cell.classList.contains(`${prefix}-table-cell--pin-right`)).toBe(true);

    drop = true;
    list.updateItem(1, { A: "changed" });
    const cleared = Array.from(
      root.querySelector<HTMLElement>('[data-index="0"]')!.querySelectorAll<HTMLElement>('[role="gridcell"]'),
    ).find((el) => el.textContent === "1")!;
    expect(cleared.classList.contains("cell-user")).toBe(false);
    expect(cleared.classList.contains(`${prefix}-table-cell`)).toBe(true);
    expect(cleared.classList.contains(`${prefix}-table-cell--right`)).toBe(true);
    expect(cleared.classList.contains(`${prefix}-table-cell--pin-right`)).toBe(true);
    expect(cleared.className).not.toBe("");
  });

  it("adds and later removes a callback class that extends the cell class name", () => {
    let drop = false;
    const prefix = "app";
    const user = `${prefix}-table-cell--negative`;
    const { list, root } = build({
      classPrefix: prefix,
      items: makeItems(2),
      features: [
        cellAttributes((item, column) => {
          if (column.key !== "id" || item.id !== 1 || drop) return undefined;
          return { class: user };
        }),
      ],
    });

    const cell = Array.from(
      root.querySelector<HTMLElement>('[data-index="0"]')!.querySelectorAll<HTMLElement>('[role="gridcell"]'),
    ).find((el) => el.textContent === "1")!;
    expect(cell.classList.contains(user)).toBe(true);
    expect(cell.classList.contains(`${prefix}-table-cell`)).toBe(true);

    drop = true;
    list.updateItem(1, { A: "changed" });
    const cleared = Array.from(
      root.querySelector<HTMLElement>('[data-index="0"]')!.querySelectorAll<HTMLElement>('[role="gridcell"]'),
    ).find((el) => el.textContent === "1")!;
    expect(cleared.classList.contains(user)).toBe(false);
    expect(cleared.classList.contains(`${prefix}-table-cell`)).toBe(true);
  });

  it("does not add alignment or pin classes the table left off the cell", () => {
    const { root } = build({
      items: makeItems(2),
      features: [
        cellAttributes((item, column) => {
          if (column.key !== "A" || item.id !== 1) return undefined;
          return { class: "vlist-table-cell--right vlist-table-cell--pin-right" };
        }),
      ],
    });
    const cell = cellsAt(root, 0).find((el) => el.textContent === "A0")!;
    expect(cell.classList.contains("vlist-table-cell")).toBe(true);
    expect(cell.classList.contains("vlist-table-cell--right")).toBe(false);
    expect(cell.classList.contains("vlist-table-cell--pin-right")).toBe(false);
  });

  it("does not restamp a mounted cell when another row scrolls in or updates", () => {
    const { list, root, viewport } = build({
      items: makeItems(80),
      features: [columnPin<RowItem>(), cellAttributes(() => undefined)],
    });
    (list as unknown as ColumnPinMethods).setColumnPin("A", "left");

    const retained = root.querySelector<HTMLElement>('[data-index="6"]')!;
    const cell = retained.children[0] as HTMLElement & { _pinStamp?: number };
    expect(cell.classList.contains("vlist-table-cell--pin-left")).toBe(true);
    const stamp = cell._pinStamp;
    let toggles = 0;
    const toggle = cell.classList.toggle.bind(cell.classList);
    cell.classList.toggle = (token: string, force?: boolean): boolean => {
      if (token.includes("--pin-")) toggles += 1;
      return toggle(token, force);
    };

    viewport.scrollTop = 160;
    viewport.dispatchEvent(new Event("scroll"));
    expect(retained.isConnected).toBe(true);
    expect(retained.getAttribute("data-index")).toBe("6");
    expect(toggles).toBe(0);
    expect(cell._pinStamp).toBe(stamp);

    const other = root.querySelector<HTMLElement>('[data-index="7"]')!;
    const otherCell = other.children[0] as HTMLElement & { _pinStamp?: number };
    const otherStamp = otherCell._pinStamp;
    list.updateItem(1, { A: "changed" });
    expect(other.isConnected).toBe(true);
    expect(otherCell._pinStamp).toBe(otherStamp);
  });
});

describe("cellAttributes — column move, pin and resize", () => {
  it("keeps the record on the column's cell when that cell moves", () => {
    let calls = 0;
    const { list, root } = build({
      features: [
        columnReorder<RowItem>(),
        cellAttributes((item, column) => {
          calls++;
          return { attrs: { "data-col": column.key }, class: `cell-${column.key}` };
        }),
      ],
    });

    const row = rowAt(root, 0)!;
    const name = cellFor(row, "A0")!;
    expect(name.getAttribute("data-col")).toBe("A");
    expect(name.classList.contains("cell-A")).toBe(true);
    expect(name.getAttribute("aria-colindex")).toBe("1");
    const before = calls;

    (list as unknown as ColumnReorderMethods).moveColumn("A", 1);

    const moved = cellFor(rowAt(root, 0)!, "A0")!;
    expect(moved.getAttribute("data-col")).toBe("A");
    expect(moved.classList.contains("cell-A")).toBe(true);
    expect(moved.classList.contains("vlist-table-cell")).toBe(true);
    expect(moved.getAttribute("aria-colindex")).toBe("2");
    const idCell = cellFor(rowAt(root, 0)!, "1")!;
    expect(idCell.getAttribute("data-col")).toBe("id");
    expect(idCell.classList.contains("cell-A")).toBe(false);
    expect(idCell.classList.contains("vlist-table-cell--right")).toBe(true);
    expect(calls).toBe(before);
    expect((list as unknown as ColumnReorderMethods).getColumnOrder()).toEqual(["id", "A"]);
  });

  it("keeps the record and the pin class when a column is pinned", () => {
    for (const features of [
      [columnPin<RowItem>(), cellAttributes(markA)],
      [cellAttributes(markA), columnPin<RowItem>()],
    ] as const) {
      const { list, root } = build({ features });
      const before = cellsAt(root, 1)[0]!;
      expect(before.classList.contains("cell-warn")).toBe(true);
      expect(before.getAttribute("data-col")).toBe("A");

      (list as unknown as ColumnPinMethods).setColumnPin("A", "left");

      const pinned = cellsAt(root, 1)[0]!;
      expect(pinned.classList.contains("cell-warn")).toBe(true);
      expect(pinned.getAttribute("data-col")).toBe("A");
      expect(pinned.classList.contains("vlist-table-cell")).toBe(true);
      expect(pinned.classList.contains("vlist-table-cell--pin-left")).toBe(true);
      expect(pinned.getAttribute("role")).toBe("gridcell");
      activeList?.destroy();
      activeList = null;
      activeContainer?.remove();
      activeContainer = null;
    }
  });

  it("keeps the record when a column is resized", () => {
    const { list, root } = build({ features: [cellAttributes(markA)] });
    const cell = cellsAt(root, 1)[0]!;
    expect(cell.style.width).toBe("200px");

    list.resizeColumn("A", 240);

    const resized = cellsAt(root, 1)[0]!;
    expect(resized.classList.contains("cell-warn")).toBe(true);
    expect(resized.getAttribute("data-col")).toBe("A");
    expect(resized.getAttribute("title")).toBe("A1");
    expect(resized.style.width).toBe("240px");
    expect(resized.classList.contains("vlist-table-cell")).toBe(true);
    expect(resized.getAttribute("role")).toBe("gridcell");
  });
});

describe("cellAttributes — clear and destroy", () => {
  it("destroys without throwing and decorates a following mount", () => {
    const first = build({ features: [cellAttributes(markA)] });
    expect(cellsAt(first.root, 1)[0]!.getAttribute("data-col")).toBe("A");
    expect(() => first.list.destroy()).not.toThrow();
    activeList = null;
    activeContainer?.remove();
    activeContainer = null;

    const second = build({ features: [cellAttributes(markA)] });
    expect(cellsAt(second.root, 1)[0]!.getAttribute("data-col")).toBe("A");
  });
});

describe("cellAttributes — data() placeholders", () => {
  it("gives placeholder cells nothing until their chunk arrives", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const pending: Array<{
      offset: number;
      limit: number;
      res: (value: AdapterResponse<RowItem>) => void;
    }> = [];
    const adapter = {
      read: ({ offset, limit }: { offset: number; limit: number }) =>
        new Promise<AdapterResponse<RowItem>>((res) => pending.push({ offset, limit, res })),
    };

    const calls: string[] = [];
    const list = createVList<RowItem>(
      { container, items: [], item: { height: 32, template: (item) => item.A } },
      [
        table<RowItem>({
          rowHeight: 32,
          headerHeight: 32,
          fillWidth: false,
          columns: COLUMNS,
          features: [
            cellAttributes<RowItem>((item, column) => {
              calls.push(`${item.id}:${column.key}`);
              return column.key === "A"
                ? { class: "cell-user", attrs: { "data-owner": String(item.id) } }
                : undefined;
            }),
          ],
        }),
        data<RowItem>({ adapter, total: 400 }),
      ],
    );

    const page = (count: number, start: number): RowItem[] =>
      Array.from({ length: count }, (_, i) => ({ id: start + i, A: `A${start + i - 1}` }));
    const tick = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      await tick();
      expect(pending.length).toBeGreaterThan(0);
      pending.shift()!.res({ items: page(100, 1), total: 400, hasMore: true });
      await tick();

      const viewport = container.querySelector<HTMLElement>(".vlist-viewport")!;
      viewport.scrollTop = 32 * 210;
      viewport.dispatchEvent(new Event("scroll"));
      await tick(120);

      const rows = Array.from(container.querySelectorAll<HTMLElement>('.vlist-table-row[role="row"]'));
      const placeholders = rows.filter((el) => el.classList.contains("vlist-item--placeholder"));
      expect(placeholders.length).toBeGreaterThan(0);
      for (const el of placeholders) {
        const cell = el.querySelector<HTMLElement>('[role="gridcell"]')!;
        expect(cell.hasAttribute("data-owner")).toBe(false);
        expect(cell.classList.contains("cell-user")).toBe(false);
      }
      expect(calls.filter((id) => id.startsWith("__placeholder_"))).toEqual([]);

      for (const read of pending.splice(0)) {
        read.res({ items: page(read.limit, read.offset + 1), total: 400, hasMore: true });
      }
      await tick(120);
      const loaded = Array.from(container.querySelectorAll<HTMLElement>('.vlist-table-row[role="row"]'))
        .filter((el) => !el.classList.contains("vlist-item--placeholder") && Number.isFinite(Number(el.dataset.id)));
      expect(loaded.length).toBeGreaterThan(0);
      for (const el of loaded) {
        const cell = el.querySelector<HTMLElement>('[role="gridcell"]')!;
        expect(cell.getAttribute("data-owner")).toBe(el.getAttribute("data-id"));
        expect(cell.classList.contains("cell-user")).toBe(true);
      }
    } finally {
      list.destroy();
      container.remove();
    }
  });
});
