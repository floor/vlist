/**
 * vlist/table — cellAttributes() feature
 *
 * Opt-in per-cell classes and attributes for
 * `table({ features: [cellAttributes(fn)] })`. The callback returns
 * `{ class, attrs }` for one data cell; the feature wraps the table
 * renderer and applies the record after every paint.
 *
 * The renderer owns the cell's class, role, column index and position, and
 * a column reorder moves the cell element with its column. This module
 * remembers what it wrote on the element and diffs it when the item, the
 * row index or the column key changes, and re-adds its own class names on
 * every frame. The cell's own class, its center and right alignment
 * classes, and its pin classes are reserved and never added or recorded.
 * Any other class still on the cell after this feature's own classes are
 * removed belongs to the table too. A released element carries its own
 * memo, and the pool drops the cell with the row.
 *
 * Mounted only through `table({ features: [cellAttributes()] })`. Not
 * imported by `table()`, so a plain table pays nothing for it.
 */

import type { Range, VListItem } from "../../types";
import { PLACEHOLDER_ID_PREFIX } from "../../constants";
import type { PluginContext, VListPlugin } from "../../core/types";
import type { TableRendererInstance } from "./renderer";
import type { TableFeature } from "./feature";
import type { CellAttributes, TableColumn, TableLayout } from "./types";

/** Attributes the table owns on a cell; a record naming one never overrides it. */
const RESERVED_ATTRS = new Set(["role", "aria-colindex", "style", "class"]);

const DATA_ROW_ROLE = "row";
const GROUP_HEADER_ROLE = "presentation";
const CELL_ROLE = "gridcell";

/** Split a `class` string, dropping empty names (`classList.add` rejects ""). */
const classNames = (value: string | undefined): string[] =>
  value ? value.split(/\s+/).filter(Boolean) : [];

/**
 * Built-in cell classes. Reserved even when the table has not painted them
 * yet, so a callback cannot invent an alignment or a pin. Other modifiers,
 * such as `${prefix}-table-cell--negative`, stay the caller's.
 */
const isReservedCellClass = (prefix: string, name: string): boolean => {
  const cell = `${prefix}-table-cell`;
  return name === cell
    || name === `${cell}--center`
    || name === `${cell}--right`
    || name.startsWith(`${cell}--pin-`);
};

/** A row whose item has not loaded yet: `data()` paints it with a generated id. */
const isPlaceholder = (item: VListItem): boolean =>
  String(item.id).startsWith(PLACEHOLDER_ID_PREFIX);

interface CellMemo<T extends VListItem> {
  item: T;
  index: number;
  columnKey: string;
  /** Attribute names this feature wrote and must remove when the record drops them. */
  names: string[];
  /** Class names this feature added and must remove when the record drops them. */
  classes: string[];
}

/** A cell element carrying the attributes this feature wrote on it. */
type MemoCell<T extends VListItem> = HTMLElement & {
  __vlistCellAttrs?: CellMemo<T>;
};

/**
 * Add classes and attributes to table cells.
 *
 * ```ts
 * table({
 *   columns,
 *   features: [cellAttributes((item, column) => column.key === "balance" && item.balance < 0
 *     ? { class: "cell--negative", attrs: { "data-col": column.key } }
 *     : undefined)],
 * })
 * ```
 *
 * The callback runs when a cell is mounted for an item or its item, row
 * index or column key changes — not on selection, focus, reorder or resize.
 * Group-header rows and placeholder rows are never decorated. The reserved
 * names `role`, `aria-colindex`, `style` and `class` are ignored in any
 * spelling: HTML attribute names compare case-insensitively.
 */
export function cellAttributes<T extends VListItem = VListItem>(
  fn: (item: T, column: TableColumn<T>, rowIndex: number) => CellAttributes | void,
): TableFeature<T> {
  return {
    name: "cellAttributes",

    attach(plugin: VListPlugin<T>): void {
      const prevSetup = plugin.setup;
      plugin.setup = (ctx: PluginContext<T>): void => {
        prevSetup?.call(plugin, ctx);
        const replaceRenderer = ctx.hooks.get("_wrapTableRenderer") as
          | ((
              wrap: (
                prev: TableRendererInstance<T> | null,
              ) => TableRendererInstance<T> | null,
            ) => void)
          | undefined;
        const getLayout = ctx.hooks.get("_getTableLayout") as
          | (() => TableLayout<T>)
          | undefined;
        const prefix = ctx.config.classPrefix;
        replaceRenderer?.((base) =>
          base && getLayout ? wrapRenderer(base, fn, getLayout, prefix) : base,
        );
      };
    },
  };
}

function wrapRenderer<T extends VListItem>(
  base: TableRendererInstance<T>,
  fn: (item: T, column: TableColumn<T>, rowIndex: number) => CellAttributes | void,
  getLayout: () => TableLayout<T>,
  classPrefix: string,
): TableRendererInstance<T> {
  const strip = (el: MemoCell<T>): void => {
    const memo = el.__vlistCellAttrs;
    if (!memo) return;
    for (let i = 0; i < memo.names.length; i++) el.removeAttribute(memo.names[i]!);
    if (memo.classes.length > 0) el.classList.remove(...memo.classes);
    delete el.__vlistCellAttrs;
  };

  const decorate = (
    el: MemoCell<T>,
    index: number,
    item: T,
    column: TableColumn<T>,
  ): void => {
    let memo = el.__vlistCellAttrs;
    if (!memo || memo.item !== item || memo.index !== index || memo.columnKey !== column.key) {
      const record = fn(item, column, index);
      const attrs = record?.attrs;
      const names: string[] = [];
      if (attrs) {
        for (const raw in attrs) {
          const name = raw.toLowerCase();
          if (RESERVED_ATTRS.has(name)) continue;
          if (!names.includes(name)) names.push(name);
          const value = attrs[raw];
          if (value === null || value === undefined || value === false) {
            el.removeAttribute(name);
          } else {
            el.setAttribute(name, value === true ? "" : String(value));
          }
        }
      }
      if (memo) {
        for (let i = 0; i < memo.names.length; i++) {
          const name = memo.names[i]!;
          if (!names.includes(name)) el.removeAttribute(name);
        }
        if (memo.classes.length > 0) el.classList.remove(...memo.classes);
      }
      // Reserved names stay out even when the cell does not carry them.
      // Anything still on the cell was not recorded by this feature.
      const wanted = classNames(record?.class);
      const classes: string[] = [];
      for (let c = 0; c < wanted.length; c++) {
        const name = wanted[c]!;
        if (isReservedCellClass(classPrefix, name) || el.classList.contains(name) || classes.includes(name)) {
          continue;
        }
        classes.push(name);
      }
      memo = {
        item,
        index,
        columnKey: column.key,
        names,
        classes,
      };
      el.__vlistCellAttrs = memo;
    }
    if (memo.classes.length > 0) el.classList.add(...memo.classes);
  };

  const render: TableRendererInstance<T>["render"] = (
    items: T[],
    range: Range,
    selectedIds: Set<string | number>,
    focusedIndex: number,
    origin?: number,
  ): void => {
    base.render(items, range, selectedIds, focusedIndex, origin);
    const columns = getLayout().columns;
    for (let i = range.start; i <= range.end; i++) {
      const item = items[i - range.start];
      if (!item) continue;
      const row = base.getElement(i);
      if (!row) continue;
      const role = row.getAttribute("role");
      const cells = row.children;
      if (role === GROUP_HEADER_ROLE || isPlaceholder(item)) {
        for (let c = 0; c < cells.length; c++) {
          const cell = cells[c] as MemoCell<T>;
          if (cell.getAttribute("role") === CELL_ROLE) strip(cell);
        }
        continue;
      }
      if (role !== DATA_ROW_ROLE) continue;
      const count = cells.length < columns.length ? cells.length : columns.length;
      for (let c = 0; c < count; c++) {
        const cell = cells[c] as MemoCell<T>;
        if (cell.getAttribute("role") !== CELL_ROLE) continue;
        const column = columns[c]!.def;
        decorate(cell, i, item, column);
      }
    }
  };

  return { ...base, render };
}
