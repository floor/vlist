/**
 * vlist/table - Types
 * Types for data table layout with columns, resizable headers, and cell rendering.
 *
 * A table transforms a flat list of items into rows of cells:
 * - Each row corresponds to one item (1:1 mapping, unlike grid)
 * - Each cell is positioned horizontally according to its column definition
 * - A sticky header row displays column labels and resize handles
 * - Columns can be resized by dragging header borders
 * - Fixed and function-based row heights are supported; rows are not auto-measured
 */

import type { VListItem } from "../../types";

/**
 * How a table fills leftover horizontal space when its columns are narrower
 * than the container.
 *
 * - `"stretch"` — grow columns proportionally to fill the width
 * - `"spacer"` — keep column widths, extend the row with empty trailing space
 */
export type TableFillMode = "stretch" | "spacer";

// =============================================================================
// Column Definition
// =============================================================================

/** Definition for a single table column */
export interface TableColumn<T extends VListItem = VListItem> {
  /** Unique column key — used for identification and as default item property accessor */
  key: string;

  /**
   * Header label — string or DOM element.
   *
   * A supplied control outside the focusable set (`a[href]`, `button`, `input`,
   * `select`, `textarea`, `[tabindex]`) — a custom element with a button in its
   * shadow root, or a `div` with `role="button"` and no `tabindex` — runs its
   * own handler and the click still reaches the cell, which sorts the column
   * when it is sortable: give it `tabindex`, or call `stopPropagation()` in its
   * handler. For an action a keyboard user must reach, supply a `button`.
   */
  label: string | HTMLElement;

  /**
   * Initial column width in pixels.
   * If omitted, remaining space is distributed equally among columns without a width.
   */
  width?: number;

  /** Minimum column width in pixels (default: 50) */
  minWidth?: number;

  /** Maximum column width in pixels (default: Infinity) */
  maxWidth?: number;

  /**
   * Whether this column can be resized (default: inherits from TableConfig.resizable).
   * Set to `false` to lock a specific column's width.
   */
  resizable?: boolean;

  /**
   * Cell template — renders the cell content for this column.
   *
   * If omitted, the cell displays `String(item[column.key])` as text content.
   *
   * @param item - The row's data item
   * @param column - This column definition (for context)
   * @param rowIndex - The flat item index in the data array
   * @returns HTML string or DOM element for the cell
   */
  cell?: (item: T, column: TableColumn<T>, rowIndex: number) => string | HTMLElement;

  /**
   * Header template — custom render for the header cell.
   *
   * If omitted, the header displays `column.label` (string or element).
   *
   * @param column - This column definition
   * @returns HTML string or DOM element for the header cell
   */
  header?: (column: TableColumn<T>) => string | HTMLElement;

  /** Text alignment within cells (default: 'left') */
  align?: "left" | "center" | "right";

  /**
   * Whether clicking this column's header emits a sort event (default: false).
   * The table feature does NOT sort data — it emits `column:sort` and the
   * consumer is responsible for reordering items via `setItems()`.
   */
  sortable?: boolean;

  /**
   * Initial pin side for this column (`"left"` or `"right"`).
   * Does nothing unless `columnPin()` is passed in `table({ features })`.
   * Pinned columns stay visible while unpinned columns scroll horizontally.
   */
  pin?: "left" | "right";

  /**
   * Whether this column can be reordered when `columnReorder()` is passed in
   * `table({ features })` (default: `true`). Does nothing without `columnReorder()`.
   * Set to `false` to lock a column in place.
   */
  reorderable?: boolean;
}

// =============================================================================
// Table Configuration
// =============================================================================

/** Configuration for the withTable feature */
export interface TableConfig<T extends VListItem = VListItem> {
  /** Column definitions (required, at least one column) */
  columns: TableColumn<T>[];

  /**
   * Row height in pixels.
   *
   * - `number` — Fixed height for all rows (fast path)
   * - `(index: number) => number` — Variable height per row
   *
   * At runtime, either `rowHeight` or `estimatedRowHeight` is required.
   * When supplied, `rowHeight` determines row sizes; rows are not auto-measured.
   *
   * Each row's height is configured here and never measured, so `table()` conflicts
   * with `autosize()`. An explicit `autosize()` plugin throws the core conflict
   * error; the `vlist/config` route wires `autosize()` when only an estimate
   * is given (`item.estimatedHeight`) and throws before building.
   */
  rowHeight: number | ((index: number) => number);

  /**
   * Satisfies the runtime "rowHeight or estimatedRowHeight is required" check.
   *
   * @deprecated Since 3.3.0; will be removed in 4.0. Use `rowHeight` for fixed
   * rows, or a `rowHeight` function with the `remeasureItem(index)` API
   * for heights that change after creation. Non-production builds warn once per
   * `table()` call when this option is supplied.
   *
   * The value is not used to size rows. Without `rowHeight`, rows retain the
   * core item size: `item.height`, then `item.estimatedHeight`, then 40 px
   * (the fallback in `src/core/create.ts`, `resolveSizeConfig`). If supplied,
   * `rowHeight` takes precedence, whether a number or a function.
   *
   * Table rows use configured heights, so `table()` conflicts with `autosize()`.
   * An explicit `autosize()` plugin throws the core conflict error; the
   * `vlist/config` route wires `autosize()` when only an estimate is given
   * (`item.estimatedHeight`) and throws before building.
   *
   * Rows are not measured via ResizeObserver; tall cell content is clipped
   * at the row height. See #345.
   */
  estimatedRowHeight?: number;

  /** Header row height in pixels (default: same as rowHeight when fixed, or 40) */
  headerHeight?: number;

  /** Enable column resizing globally (default: true) */
  resizable?: boolean;

  /** Default minimum column width in pixels (default: 50) */
  minColumnWidth?: number;

  /** Default maximum column width in pixels (default: Infinity) */
  maxColumnWidth?: number;

  /**
   * Make rows span the full container width when the columns don't (default:
   * `"spacer"`). A no-op once columns already overflow the container — the
   * table scrolls horizontally as usual.
   *
   * - `"spacer"` (default) — keep every column's exact width and extend the row
   *   with empty trailing space, so column widths stay meaningful while rows
   *   still reach the container edge (background, row borders, striping
   *   included).
   * - `"stretch"` (or `true`) — grow columns proportionally to their current
   *   width (respecting `maxWidth`) so the columns themselves fill the width.
   * - `false` — opt out: the table is exactly as wide as the sum of its
   *   columns, leaving empty space to the right when they don't fill it.
   */
  fillWidth?: boolean | TableFillMode;

  /** Show vertical borders between columns (default: false) */
  columnBorders?: boolean;

  /** Show horizontal borders between rows (default: true) */
  rowBorders?: boolean;

  /**
   * Enable multi-column sorting via Shift/Ctrl/Meta + click or Enter/Space
   * (default: false; enabled when set to `true` or when `sort` is initialized
   * with an array).
   */
  multiSort?: boolean;

  /**
   * Sort indicator for one or more columns.
   * Accepts a single `{ key, direction }` object or an array of `TableSort`
   * descriptors ordered by priority (primary sort first).
   * The table renders indicators in the header but does NOT sort data.
   */
  sort?: TableSort | TableSort[];
}

/** Single column sort descriptor */
export interface TableSort {
  /** Column key currently sorted by */
  key: string;
  /** Sort direction */
  direction: "asc" | "desc";
}

// =============================================================================
// Row Attributes
// =============================================================================

/**
 * Extra classes and attributes for one table row, returned by the
 * `rowAttributes()` callback.
 *
 * - `class` is added after the table's own classes on a data row, so the
 *   built-in state classes (`--selected`, `--focused`, striping) always win
 *   over it.
 * - `attrs` are set on the row element. A `null`, `undefined` or `false`
 *   value removes the attribute; `true` sets it to `""`.
 *
 * The table owns `id`, `role`, `data-index`, `data-id`, `aria-rowindex` and
 * `aria-selected`; a record that names one never overrides it. Group-header
 * rows are never decorated.
 */
export interface RowAttributes {
  /** Extra class names for the row */
  class?: string | undefined;
  /** Attributes to set on the row element */
  attrs?: Record<string, string | number | boolean | null | undefined> | undefined;
}

/**
 * Extra classes and attributes for one table cell, returned by the
 * `cellAttributes()` callback. Same shape as {@link RowAttributes}.
 *
 * - `class` is added beside the table's own cell classes (`vlist-table-cell`
 *   and an alignment or pin class). The feature only adds and removes the
 *   names it wrote.
 * - `attrs` are set on the `role="gridcell"` element. A `null`, `undefined`
 *   or `false` value removes the attribute; `true` sets it to `""`.
 *
 * The table owns `role`, `aria-colindex`, `style` and `class` (as an
 * attribute). A record that names one never overrides it. Placeholder rows
 * and group headers are never decorated.
 */
export interface CellAttributes {
  /** Extra class names for the cell */
  class?: string | undefined;
  /** Attributes to set on the cell element */
  attrs?: Record<string, string | number | boolean | null | undefined> | undefined;
}

// =============================================================================
// Resolved Column (internal — widths computed)
// =============================================================================

/** Column with resolved pixel width (internal use) */
export interface ResolvedColumn<T extends VListItem = VListItem> {
  /** Original column definition */
  def: TableColumn<T>;

  /** Index in the columns array */
  index: number;

  /** Resolved width in pixels */
  width: number;

  /** Resolved minimum width */
  minWidth: number;

  /** Resolved maximum width */
  maxWidth: number;

  /** Whether this column is resizable */
  resizable: boolean;

  /** Left offset in pixels (cumulative) */
  offset: number;
}

// =============================================================================
// Table Layout
// =============================================================================

/**
 * TableLayout — manages column widths, offsets, and resize operations.
 *
 * Columns are laid out left-to-right. When the total column width exceeds
 * the container width, the table scrolls horizontally. When columns fit
 * within the container, remaining space is distributed.
 */
export interface TableLayout<T extends VListItem = VListItem> {
  /** Current resolved columns (with computed widths and offsets) */
  readonly columns: readonly ResolvedColumn<T>[];

  /** Total rendered width in pixels — the sum of column widths, or the
   *  container width when a `fillWidth` mode extends rows to span it */
  readonly totalWidth: number;

  /** Resolve column widths given available container width */
  resolve: (containerWidth: number) => void;

  /** Update column definitions (e.g., after reorder or config change) */
  updateColumns: (columns: TableColumn<T>[]) => void;

  /**
   * Resize a column by index.
   * Clamps to min/max width. Recalculates offsets for subsequent columns.
   * Returns the actual new width after clamping.
   */
  resizeColumn: (columnIndex: number, newWidth: number) => number;

  /** Get the resolved column at a given index */
  getColumn: (index: number) => ResolvedColumn<T> | undefined;

  /** Get the column whose horizontal range contains `x` pixels from left */
  getColumnAtX: (x: number) => ResolvedColumn<T> | undefined;

  /** Get the X offset for a column */
  getColumnOffset: (columnIndex: number) => number;

  /** Get the width for a column */
  getColumnWidth: (columnIndex: number) => number;
}

// =============================================================================
// Table Header
// =============================================================================

/**
 * TableHeader — manages the sticky header row above the viewport.
 *
 * The header is a positioned DOM element containing one cell per column.
 * It stays fixed at the top while rows scroll beneath it. Resize handles
 * are rendered at column borders for drag-to-resize interaction.
 */
export interface TableHeader<T extends VListItem = VListItem> {
  /** The header DOM element */
  readonly element: HTMLElement;

  /** Update header cell positions and widths (call after layout.resolve) */
  update: (layout: TableLayout<T>) => void;

  /** Update sort indicator display (single column or priority-ordered array) */
  updateSort: (keyOrSorts: string | null | readonly TableSort[], direction?: "asc" | "desc") => void;

  /** Rebuild header cells (call after column definitions change) */
  rebuild: (layout: TableLayout<T>) => void;

  /** Show the header */
  show: () => void;

  /** Hide the header */
  hide: () => void;

  /** Destroy and remove header DOM */
  destroy: () => void;
}

// =============================================================================
// Table Renderer
// =============================================================================

/**
 * TableRenderer — renders virtualized rows with cell-based layout.
 *
 * Each row is an absolutely positioned element (like the list renderer),
 * containing child elements for each cell. Cells are sized and positioned
 * according to the resolved column layout.
 */
export interface TableRenderer<T extends VListItem = VListItem> {
  /** Render rows for a range, with cell-based layout */
  render: (
    items: T[],
    range: import("../../types").Range,
    selectedIds: Set<string | number>,
    focusedIndex: number,
  ) => void;

  /** Update a single row (e.g., after selection change) */
  updateItem: (
    index: number,
    item: T,
    isSelected: boolean,
    isFocused: boolean,
  ) => void;

  /** Update only CSS classes on a rendered row */
  updateItemClasses: (
    index: number,
    isSelected: boolean,
    isFocused: boolean,
  ) => void;

  /** Get rendered row element by item index */
  getElement: (index: number) => HTMLElement | undefined;

  /** Update cell positions and widths after column resize */
  updateColumnLayout: (layout: TableLayout<T>) => void;

  /** Clear all rendered rows */
  clear: () => void;

  /** Destroy renderer and cleanup */
  destroy: () => void;
}

// =============================================================================
// Table Events (emitted via the vlist emitter)
// =============================================================================

/** Payload for column:resize event */
export interface ColumnResizeEvent {
  /** Column key */
  key: string;

  /** Column index */
  index: number;

  /** Previous width in pixels */
  previousWidth: number;

  /** New width in pixels */
  width: number;
}

/** Payload for column:sort event */
export interface ColumnSortEvent {
  /** Column key */
  key: string;

  /** Column index */
  index: number;

  /** Current sort direction (toggles on each click: null → asc → desc → null) */
  direction: "asc" | "desc" | null;

  /** Active sort columns in priority order (primary first) */
  sorts?: TableSort[];
}

/**
 * Payload for column:click event.
 *
 * Emitted when a header cell is clicked — before `column:sort` for a sortable
 * column. A click on interactive content the caller supplied inside the cell (a
 * button in the label) is left to that content and emits neither. A pointer
 * click or tap only: Enter and Space emit `column:sort` on a sortable header
 * and never this event.
 */
export interface ColumnClickEvent {
  /** Column key */
  key: string;

  /** Column index */
  index: number;

  /** Original mouse event */
  event: MouseEvent;
}

/** Payload for the `column:pin` event. */
export interface ColumnPinEvent {
  /** Column key */
  key: string;

  /** Resolved column index after re-partitioning */
  index: number;

  /** New pin side, or `null` when the column was unpinned */
  pin: "left" | "right" | null;

  /** Current map of all pinned columns by key */
  pins: Record<string, "left" | "right">;

  /** Full resolved column key order (`[...left, ...unpinned, ...right]`) */
  order: string[];
}

/** Payload for the `column:reorder` event. */
export interface ColumnReorderEvent {
  /** Moved column key */
  key: string;

  /** Previous resolved column index */
  fromIndex: number;

  /** New resolved column index */
  toIndex: number;

  /** Full resolved column key order after the move */
  order: string[];
}
