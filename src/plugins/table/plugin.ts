/**
 * vlist — Table Plugin
 *
 * Switches from list layout to a data table with columns, resizable headers,
 * sticky header row, and cell-based rendering.
 *
 * Priority 10 — runs before selection (50) so layout is ready.
 *
 * Restrictions:
 * - Cannot be combined with grid, masonry, or autosize
 * - Cannot be combined with horizontal orientation
 * - Cannot be combined with reverse mode
 */

import type { VListItem } from "../../types";
import type { VListPlugin, PluginContext, ResolvedConfig } from "../../core/types";
import type { EngineState } from "../../core/state";
import type { SizeCache } from "../../core/sizes";

import { createTableLayout } from "./layout";
import { createTableHeader, toSorts } from "./header";
import { createTableRenderer, type TableRendererInstance } from "./renderer";
import { syncTableScrollRange, tableScrollTimeline } from "./timeline";

import type {
  TableConfig,
  TableColumn,
  TableLayout,
  TableHeader,
  TableSort,
  ColumnResizeEvent,
  ColumnSortEvent,
  ColumnClickEvent,
} from "./types";
import type { TableFeature, TableFeatureMethods } from "./feature";
import type { ColumnPinMethods } from "./pin";
import type { ColumnReorderMethods } from "./reorder";

// =============================================================================
// Config
// =============================================================================

const EMPTY_ID_SET: Set<string | number> = new Set();

export interface TablePluginConfig<T extends VListItem = VListItem> extends TableConfig<T> {
  /**
   * Features mounted by this table, in array order. `columnPin()` is one.
   * Each feature reads the others' hooks when it uses them, so order does
   * not decide whether a lookup after setup can see a feature listed later.
   * `attach` runs before this plugin is returned, which is before its hooks
   * are compiled.
   */
  features?: readonly TableFeature<T>[];
}

// =============================================================================
// Factory
// =============================================================================

/** Methods the table plugin adds to the list instance. */
export interface TableMethods<T extends VListItem = VListItem> {
  /** Replace the column definitions. */
  updateColumns(columns: TableColumn<T>[]): void;
  /** Resize one column by key or index. */
  resizeColumn(keyOrIndex: string | number, width: number): void;
  /** Current width of every column, by key. */
  getColumnWidths(): Record<string, number>;
  /** Set the sort column(s) and direction. */
  setSort(keyOrSorts: string | null | readonly TableSort[], direction?: "asc" | "desc"): void;
  /** Current primary sort column and direction. */
  getSort(): { key: string | null; direction: "asc" | "desc" };
  /** Current sort columns in priority order (primary first). */
  getSorts(): TableSort[];
}

export function table<
  T extends VListItem,
  const F extends readonly TableFeature<T>[],
>(
  config: Omit<TablePluginConfig<T>, "features"> & { features: F },
): VListPlugin<T, TableMethods<T> & TableFeatureMethods<F>>;
export function table<T extends VListItem = VListItem>(
  config: Omit<TablePluginConfig<T>, "features"> & {
    features:
      | readonly [
          TableFeature<T, ColumnPinMethods>,
          TableFeature<T, ColumnReorderMethods>,
          ...(readonly TableFeature<T>[]),
        ]
      | readonly [
          TableFeature<T, ColumnReorderMethods>,
          TableFeature<T, ColumnPinMethods>,
          ...(readonly TableFeature<T>[]),
        ];
  },
): VListPlugin<T, TableMethods<T> & ColumnPinMethods & ColumnReorderMethods>;
export function table<T extends VListItem = VListItem>(
  config: Omit<TablePluginConfig<T>, "features"> & {
    features:
      | readonly [TableFeature<T, ColumnPinMethods>, ...(readonly TableFeature<T>[])]
      | readonly [...(readonly TableFeature<T>[]), TableFeature<T, ColumnPinMethods>];
  },
): VListPlugin<T, TableMethods<T> & ColumnPinMethods>;
export function table<T extends VListItem = VListItem>(
  config: Omit<TablePluginConfig<T>, "features"> & {
    features:
      | readonly [TableFeature<T, ColumnReorderMethods>, ...(readonly TableFeature<T>[])]
      | readonly [...(readonly TableFeature<T>[]), TableFeature<T, ColumnReorderMethods>];
  },
): VListPlugin<T, TableMethods<T> & ColumnReorderMethods>;
export function table<T extends VListItem = VListItem>(
  config: TablePluginConfig<T>,
): VListPlugin<T, TableMethods<T>>;
export function table<T extends VListItem = VListItem>(
  config: TablePluginConfig<T>,
): VListPlugin<T, TableMethods<T>> {
  if (!config.columns?.length) {
    throw new Error("[vlist] table: columns must be a non-empty array");
  }

  if (config.rowHeight === undefined && config.estimatedRowHeight === undefined) {
    throw new Error("[vlist] table: either rowHeight or estimatedRowHeight is required");
  }

  // Once per factory call, not per rendered row or reuse of this plugin instance.
  if (process.env.NODE_ENV !== "production" && config.estimatedRowHeight !== undefined) {
    console.warn(
      "[vlist] table: estimatedRowHeight is deprecated in 3.3.0 and will be removed in 4.0. " +
        "It does not size or measure rows. Use rowHeight for fixed rows, or a rowHeight " +
        "function with the remeasureItem(index) API for rows that change size after creation.",
    );
  }

  let tableLayout: TableLayout<T> | null = null;
  let tableHeader: (TableHeader<T> & { syncScroll: (scrollLeft: number) => void }) | null = null;
  let tableRenderer: TableRendererInstance<T> | null = null;
  // A replacement list can install this same plugin before the old list is
  // destroyed. Only the install that still owns the header and renderer may clear them.
  let installs = 0;
  let engineState: EngineState;
  let scroll: PluginContext<T>["scroll"];
  let lastOrigin = 0;
  let sizeCache: SizeCache;
  let storedCtx: PluginContext<T> | null = null;
  // The cross size the layout was last resolved against. Used to tell a
  // height-only viewport change (a horizontal scrollbar appearing or
  // disappearing) from a resize that actually changes column space.
  let resolvedCross = 0;

  let selectedIdsGetter: (() => Set<string | number>) | null = null;
  let focusedIndexGetter: (() => number) | null = null;
  // The focus owner's layout-change sync (selection() or a11y()): table()
  // replaces the core pipeline, so their per-row state function never runs
  // here and a re-grouped layout would leave their index — and the announced
  // row — on the item that moved into the old row.
  let syncFocusFn: (() => void) | null = null;
  let selectionResolved = false;

  let lastAriaRowCount = -1;
  let lastContentTotalSize = -1;

  // Resolved once on first render: when the groups plugin is active it runs the
  // table in LAYOUT-index space (header pseudo-entries interleaved with data
  // rows) and exposes _layoutToDataIndex to translate back. Stays null for a
  // plain table (layout space == data space). All plugin setups complete before
  // the first render, so a one-shot resolve is safe regardless of plugin order.
  let layoutToDataFn: ((layoutIndex: number) => number) | null = null;
  let layoutToDataResolved = false;

  function resolveSelectionMethods(): void {
    if (selectionResolved || !storedCtx) return;
    selectionResolved = true;
    selectedIdsGetter = (storedCtx.hooks.get("_getSelectedIds") as (() => Set<string | number>)) ?? null;
    focusedIndexGetter =
      // The ring compares this to the row's LAYOUT index, the one the
      // renderer paints. a11y() keeps focus in data space and publishes that
      // promise as _getFocusedIndex (tree() reads it), plus a layout-space
      // companion for renderers like this one; prefer the companion when it
      // is there and fall back to the data-space hook, which is what
      // selection() and tree() publish and already speak layout here.
      (storedCtx.hooks.get("_getFocusedLayoutIndex") as (() => number)) ??
      (storedCtx.hooks.get("_getFocusedIndex") as (() => number)) ??
      null;
    syncFocusFn = (storedCtx.hooks.get("_syncFocusState") as (() => void)) ?? null;
  }

  // =========================================================================
  // Render Functions
  // =========================================================================

  // Persistent per-render buffers — hoisted to avoid per-frame allocation
  const rangeItems: T[] = [];
  const range = { start: 0, end: 0 };

  function tableRenderIfNeeded(): void {
    if (engineState.destroyed || !storedCtx || !tableRenderer || !tableLayout) {
      return;
    }

    const containerSize = engineState.containerSize;
    const totalItems = engineState.totalItems;
    if (containerSize <= 0) {
      return;
    }

    // groups() paints a header pseudo-entry per group between the data rows,
    // and publishes the layout-space item accessor from a microtask (data()
    // claims the item getter at priority 20, after groups() at 11). Until then
    // `i` below is a LAYOUT index — data-index, the rendered id and every
    // activator read it that way — while items.at(i) is still the data-space
    // getter, so painting would stamp data-space rows with layout-space
    // indices and an activation in that window lands one item off (#396).
    // Nothing is on screen before the task ends, so hold the first paint until
    // groups() says its accessor is in place; its force() paints then.
    const layoutPending = storedCtx.hooks.get("_groupsLayoutPending") as (() => boolean) | undefined;
    if (layoutPending?.()) return;

    // Update aria-rowcount when item count changes (+1 for header row).
    // Rows arriving are not a resize, and on a pinned page table the range
    // read during setup still sees an empty scrollWidth. The rows rendered
    // below are what widen it, so the range is read again after them.
    const ariaRowCount = totalItems + 1;
    let rangeStale = false;
    if (ariaRowCount !== lastAriaRowCount) {
      lastAriaRowCount = ariaRowCount;
      storedCtx.dom.root.setAttribute("aria-rowcount", `${ariaRowCount}`);
      rangeStale = true;
    }

    if (totalItems === 0) {
      tableRenderer.clear();
      if (rangeStale) syncTableScrollRange(storedCtx.dom.root, storedCtx.dom.viewport);
      return;
    }

    // Calculate visible range
    const origin = scroll.getRenderOrigin();
    const scrollPos = scroll.getPixelEquivalent();
    const overscan = storedCtx.config.overscan;
    const visStart = Math.max(0, sizeCache.indexAtOffset(scrollPos));
    const visEnd = Math.min(totalItems - 1, sizeCache.indexAtOffset(scrollPos + containerSize) + 1);
    const renderStart = Math.max(0, visStart - overscan);
    const renderEnd = Math.min(totalItems - 1, visEnd + overscan);

    // An origin move with an unchanged range must still commit (issue 025).
    if (
      renderStart === engineState.prevRangeStart &&
      renderEnd === engineState.prevRangeEnd &&
      !engineState.renderPending &&
      origin === lastOrigin
    ) {
      return;
    }

    resolveSelectionMethods();
    // The focus owner's state pass does not run here: table() replaces the
    // core pipeline (core/create.ts, render.setFn). A layout that re-groups
    // under a still focus only shows from inside a render, so let the owner
    // settle its index and the announced row before the ring is read.
    // A plain table has no focus owner and no hook: the call is skipped.
    syncFocusFn?.();
    const selectedIds = selectedIdsGetter?.() ?? EMPTY_ID_SET;
    const focusedIndex = focusedIndexGetter?.() ?? -1;

    rangeItems.length = 0;
    for (let i = renderStart; i <= renderEnd; i++) {
      const item = storedCtx.items.at(i);
      if (item) rangeItems.push(item);
    }

    range.start = renderStart;
    range.end = renderEnd;

    tableRenderer.render(rangeItems, range, selectedIds, focusedIndex, origin);

    // Update engine state
    engineState.prevRangeStart = renderStart;
    engineState.prevRangeEnd = renderEnd;
    lastOrigin = origin;
    engineState.renderPending = false;

    // Publish the visible DATA range for the async data plugin's load hooks.
    // They read startIndex + visibleCount as a CONTIGUOUS data range (group
    // headers interrupt layout space, not data space) and are the only consumer
    // of these in table mode — the per-row visible* arrays are read solely by
    // the default render pipeline, which the table replaces, so we don't touch
    // them. When grouped, renderStart/renderEnd are layout indices; translate
    // the first and last data rows of the (overscanned) window via
    // _layoutToDataIndex (−1 for header pseudo-entries). Without this the loader
    // gets layout indices, requests a data-shifted range, and the top of the
    // viewport stays stuck on placeholders.
    if (!layoutToDataResolved) {
      layoutToDataResolved = true;
      layoutToDataFn =
        (storedCtx.hooks.get("_layoutToDataIndex") as ((i: number) => number) | undefined) ?? null;
    }

    if (layoutToDataFn) {
      let firstDataIndex = -1;
      let lastDataIndex = -1;
      for (let i = renderStart; i <= renderEnd; i++) {
        const di = layoutToDataFn(i);
        if (di >= 0) {
          if (firstDataIndex < 0) firstDataIndex = di;
          lastDataIndex = di;
        }
      }
      engineState.startIndex = firstDataIndex < 0 ? renderStart : firstDataIndex;
      engineState.visibleCount = firstDataIndex < 0 ? 0 : lastDataIndex - firstDataIndex + 1;
    } else {
      // Plain table (no groups): layout space == data space.
      engineState.startIndex = renderStart;
      engineState.visibleCount = renderEnd - renderStart + 1;
    }

    // Route content sizing through the engine so a logical handler (RFC-012)
    // sizes the content element itself instead of to the full virtual height.
    // Only resize when the total changes — the handler's refresh() re-derives
    // its geometry, so calling it per frame would be wasteful. Core re-refreshes
    // centrally on resize.
    const totalSize = sizeCache.getTotalSize();
    if (totalSize !== lastContentTotalSize) {
      lastContentTotalSize = totalSize;
      storedCtx.render.contentSize(totalSize);
    }

    if (rangeStale) syncTableScrollRange(storedCtx.dom.root, storedCtx.dom.viewport);
  }

  function tableForceRender(): void {
    if (engineState.destroyed) return;
    const totalSize = sizeCache.getTotalSize();
    const shrank = totalSize < lastContentTotalSize;
    lastContentTotalSize = -1;
    engineState.prevRangeStart = -1;
    engineState.prevRangeEnd = -1;
    engineState.renderPending = true;
    if (shrank) {
      // Resize first, then read back a source clamped by the shorter content.
      storedCtx!.render.contentSize(totalSize);
      scroll.to(scroll.getPixelEquivalent());
    }
    tableRenderIfNeeded();
  }

  function syncLayoutDOM(): void {
    if (!tableLayout || !storedCtx) return;
    tableHeader?.update(tableLayout);
    tableRenderer?.updateColumnLayout(tableLayout);
    storedCtx.dom.content.style.minWidth = `${tableLayout.totalWidth}px`;
    syncTableScrollRange(storedCtx.dom.root, storedCtx.dom.viewport);
  }

  function resizeColumns(width: number): void {
    if (!tableLayout || !storedCtx) return;
    // A classic vertical bar appearing changes clientWidth by the gutter
    // without a column-width change. The scroll range has to see that even
    // when the width guard below skips resolve().
    syncTableScrollRange(storedCtx.dom.root, storedCtx.dom.viewport);
    // Core runs the resize hooks when either viewport axis changes. A
    // height-only change is what a horizontal scrollbar appearing or
    // disappearing produces on a classic-scrollbar platform; the column
    // space is untouched, and resolve() would reassign every
    // explicit-width column from its definition, discarding a width the
    // user just dragged (#31). Skip it, and keep the header, renderer and
    // content width as they are — all three are width-derived. Table
    // lists are vertical-only, so the hook's width IS the cross size.
    if (Math.abs(width - resolvedCross) < 1) return;
    resolvedCross = width;
    tableLayout.resolve(engineState.crossSize);
    syncLayoutDOM();
  }

  // =========================================================================
  // Plugin
  // =========================================================================

  // The header row's height: the explicit headerHeight, else the row height,
  // else 40. The row sits above the viewport, so this is only the header's
  // own height. Rows start at the caller's padding.
  const headerHeightValue = config.headerHeight ??
    (typeof config.rowHeight === "number" ? config.rowHeight : 40);

  const plugin: VListPlugin<T, TableMethods<T>> = {
    name: "table",
    priority: 10,
    // autosize measures items, then this plugin's setConfig(rowHeight)
    // replaces that size function (priority 10, after autosize's 5). A row's
    // cells are laid out by the table, so the measurement is 0 and the rows
    // never grow.
    conflicts: ["grid", "masonry", "autosize"],

    validateConfig(resolvedConfig: ResolvedConfig): void {
      if (resolvedConfig.axis.primary === "x") {
        throw new Error("[vlist] table: cannot be used with horizontal orientation");
      }
      if (resolvedConfig.reverse) {
        throw new Error("[vlist] table: cannot be used with reverse mode");
      }
    },

    setup(ctx: PluginContext<T>): void {
      installs++;
      scroll = ctx.scroll;
      storedCtx = ctx;
      engineState = ctx.getState();
      sizeCache = ctx.sizes.cache;

      const { dom, config: resolvedConfig, emitter } = ctx;
      const { classPrefix } = resolvedConfig;

      // ── Resolve config ──────────────────────────────────────────
      const resizable = config.resizable ?? true;
      const minColumnWidth = config.minColumnWidth ?? 50;
      const maxColumnWidth = config.maxColumnWidth ?? Infinity;
      // Default to "spacer": fill the container while preserving column
      // widths. `false` opts out; `true` is shorthand for "stretch".
      const fillMode =
        config.fillWidth === false
          ? "none"
          : config.fillWidth === true
            ? "stretch"
            : (config.fillWidth ?? "spacer");
      const rowBorders = config.rowBorders ?? true;
      const rowHeight = config.rowHeight;

      const headerHeight = headerHeightValue;

      // ── Sort state ──────────────────────────────────────────────
      let sorts = toSorts(config.sort);

      // ── Create table layout ─────────────────────────────────────
      tableLayout = createTableLayout<T>(
        config.columns,
        minColumnWidth,
        maxColumnWidth,
        resizable,
        fillMode,
      );

      // ── Set row height ──────────────────────────────────────────
      if (rowHeight !== undefined) {
        ctx.sizes.setConfig(rowHeight);
      }
      ctx.sizes.rebuild();

      // ── CSS classes ─────────────────────────────────────────────
      dom.root.classList.add(`${classPrefix}--table`);
      if (rowBorders) dom.root.classList.add(`${classPrefix}--table-row-borders`);
      if (config.columnBorders) dom.root.classList.add(`${classPrefix}--table-col-borders`);

      // ── ARIA ────────────────────────────────────────────────────
      // The root is the grid and owns the composite role, so it is the element
      // that takes focus: the content is a rowgroup and cannot. A focus owner
      // makes it a tab stop — `_getFocusedIndex` is how a focus owner is
      // recognised here (tree() reads it the same way) and both selection()
      // and a11y() register it. Without one the grid stays out of the tab
      // order, as a display-only table should. The microtask defers past
      // plugin setup, so selection (50) and a11y (55) have registered the
      // hook by the time it runs. #352
      queueMicrotask(() => {
        if (ctx.getState().destroyed) return;
        if (ctx.hooks.get("_getFocusedIndex")) {
          dom.root.setAttribute("tabindex", "0");
        }
      });
      dom.root.setAttribute("role", "grid");
      dom.root.setAttribute("aria-colcount", `${config.columns.length}`);
      dom.viewport.setAttribute("role", "none");
      dom.content.setAttribute("role", "rowgroup");

      // Core writes `ariaLabel` onto the content element, where it names the
      // listbox. Here that element is a rowgroup and the root is the grid that
      // owns the composite role, so the name moves up with the role: an
      // element named by a child cannot be reached, and the grid took focus
      // with no accessible name at all. Moved back on destroy.
      const movedAriaLabel = dom.content.getAttribute("aria-label");
      if (movedAriaLabel !== null) {
        dom.root.setAttribute("aria-label", movedAriaLabel);
        dom.content.removeAttribute("aria-label");
      }

      // ── Resolve initial column widths ───────────────────────────
      // Core's ResizeObserver dedupes its first entry against the viewport's
      // client box and skips the hook, so the layout is resolved here and no
      // onResize call ever records that width. Record it with the resolve, or
      // the first height-only change after a drag re-resolves and discards
      // the dragged width (#31).
      resolvedCross = engineState.crossSize;
      tableLayout.resolve(resolvedCross);

      // ── Column resize handler ───────────────────────────────────
      const onColumnResize = (columnIndex: number, newWidth: number): void => {
        if (!tableLayout) return;
        const col = tableLayout.getColumn(columnIndex);
        if (!col) return;
        const previousWidth = col.width;
        const actualWidth = tableLayout.resizeColumn(columnIndex, newWidth);
        syncLayoutDOM();
        emitter.emit("column:resize" as never, {
          key: col.def.key,
          index: columnIndex,
          previousWidth,
          width: actualWidth,
        } as ColumnResizeEvent as never);
      };

      // ── Column sort handler ─────────────────────────────────────
      const onColumnSort = (event: ColumnSortEvent): void => {
        sorts = toSorts(event.sorts ?? (event.direction ? event.key : null), event.direction ?? "asc");
        tableHeader?.updateSort(sorts);
        emitter.emit("column:sort" as never, { ...event, sorts: toSorts(sorts) } as ColumnSortEvent as never);
      };

      // ── Column click handler ────────────────────────────────────
      const onColumnClick = (event: ColumnClickEvent): void => {
        emitter.emit("column:click" as never, event as never);
      };

      // ── Create table header ─────────────────────────────────────
      tableHeader = createTableHeader<T>(
        dom.root,
        dom.viewport,
        headerHeight,
        classPrefix,
        onColumnResize,
        onColumnSort,
        onColumnClick,
        config.multiSort ?? Array.isArray(config.sort),
      );
      // The row group's sticky top reads --vlist-page-pad, so page mode moves
      // the band the header follows without the table knowing about page().
      dom.root.style.setProperty("--vlist-table-header-height", `${headerHeight}px`);

      tableHeader.rebuild(tableLayout);
      if (sorts.length) tableHeader.updateSort(sorts);
      dom.content.style.minWidth = `${tableLayout.totalWidth}px`;
      syncTableScrollRange(dom.root, dom.viewport);

      // Horizontal scrolling does not move the vertical pipeline, so
      // onAfterScroll never sees a sideways drag. The listener is the
      // fallback for engines without the named scroll timeline. Where the
      // timeline exists, the compositor moves the strip and this stays off.
      let lastSyncedScrollLeft = NaN;
      const syncHeaderFollow = (): void => {
        const left = dom.viewport.scrollLeft;
        if (left === lastSyncedScrollLeft) return;
        lastSyncedScrollLeft = left;
        tableHeader?.syncScroll(left);
      };
      const followOnScroll = !tableScrollTimeline();
      if (followOnScroll) {
        dom.viewport.addEventListener("scroll", syncHeaderFollow, { passive: true });
        syncHeaderFollow();
      }

      // ── Create table renderer ───────────────────────────────────
      tableRenderer = createTableRenderer<T>(
        dom.content,
        () => sizeCache,
        tableLayout,
        config.columns,
        classPrefix,
        classPrefix,
        () => engineState.totalItems,
        resolvedConfig.striped || undefined,
        undefined,
        scroll.getRenderOrigin,
        () => ctx.config.startPadding,
      );

      // ── Wire render pipeline ────────────────────────────────────
      ctx.render.setFn(tableRenderIfNeeded, tableForceRender);

      // phase2Commit never runs, so the core rendered map stays empty.
      // search() highlights through renderedElement and would skip every row.
      ctx.hooks.method("_getRenderedElement", (layoutIndex: number): HTMLElement | null =>
        tableRenderer?.getElement(layoutIndex) ?? null,
      );

      // ── Public methods ──────────────────────────────────────────

      ctx.hooks.method("updateColumns", (columns: TableColumn<T>[]): void => {
        if (!tableLayout || !tableHeader) return;
        tableLayout.updateColumns(columns);
        tableLayout.resolve(engineState.crossSize);
        resolvedCross = engineState.crossSize;
        tableHeader.rebuild(tableLayout);
        syncLayoutDOM();
        tableRenderer?.clear();
        ctx.render.force();
      });

      ctx.hooks.method("resizeColumn", (keyOrIndex: string | number, width: number): void => {
        if (!tableLayout) return;
        const columnIndex = typeof keyOrIndex === "string"
          ? tableLayout.columns.findIndex((c) => c.def.key === keyOrIndex)
          : keyOrIndex;
        if (columnIndex >= 0) onColumnResize(columnIndex, width);
      });

      ctx.hooks.method("getColumnWidths", (): Record<string, number> => {
        if (!tableLayout) return {};
        const result: Record<string, number> = {};
        const cols = tableLayout.columns;
        for (let i = 0; i < cols.length; i++) {
          result[cols[i]!.def.key] = cols[i]!.width;
        }
        return result;
      });

      ctx.hooks.method(
        "setSort",
        (keyOrSorts: string | null | readonly TableSort[], direction: "asc" | "desc" = "asc"): void => {
          sorts = toSorts(keyOrSorts, direction);
          tableHeader?.updateSort(sorts);
        },
      );

      ctx.hooks.method("getSort", (): { key: string | null; direction: "asc" | "desc" } => ({
        key: sorts[0]?.key ?? null,
        direction: sorts[0]?.direction ?? "asc",
      }));

      ctx.hooks.method("getSorts", (): TableSort[] => toSorts(sorts));

      ctx.hooks.method("_getTableLayout", () => tableLayout);
      ctx.hooks.method("_getTableHeaderHeight", () => headerHeight);

      ctx.hooks.method("_wrapTableRenderer", (
        wrap: (
          prev: TableRendererInstance<T> | null,
        ) => TableRendererInstance<T> | null,
      ) => {
        tableRenderer = wrap(tableRenderer);
      });

      ctx.hooks.method("_updateTableForGroups", (
        isHeaderFn: (item: T) => boolean,
        headerTemplate: (key: string, groupIndex: number) => HTMLElement | string,
      ) => {
        tableRenderer?.setGroupHeaderFn(isHeaderFn, headerTemplate);
      });

      // ── Keyboard horizontal scroll ─────────────────────────────
      const crossRTL = getComputedStyle(dom.viewport).direction === "rtl";
      ctx.hooks.onKeydown((event: KeyboardEvent): void => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (!tableLayout) return;
        const cols = tableLayout.columns;
        if (cols.length === 0) return;
        const viewportWidth = dom.viewport.clientWidth;
        if (tableLayout.totalWidth <= viewportWidth) return;
        const origin = crossRTL ? tableLayout.totalWidth - viewportWidth : 0;
        const scrollLeft = dom.viewport.scrollLeft + origin;
        const go = (x: number): void => {
          dom.viewport.scrollLeft = x - origin;
          event.preventDefault();
        };
        if (event.key === "ArrowRight") {
          for (let i = 0; i < cols.length; i++) {
            if (cols[i]!.offset > scrollLeft + 1) return go(cols[i]!.offset);
          }
        } else {
          for (let i = cols.length - 1; i >= 0; i--) {
            if (cols[i]!.offset < scrollLeft - 1) return go(cols[i]!.offset);
          }
          if (scrollLeft > 0) go(0);
        }
      });

      // ── Cleanup ─────────────────────────────────────────────────
      // page() owns window resize and emits the same public event without
      // core's ResizeObserver hooks. The width guard deduplicates core resizes.
      const offResize = emitter.on("resize", ({ width }) => resizeColumns(width));
      const localHeader = tableHeader;
      const localRenderer = tableRenderer;
      ctx.hooks.onDestroy((): void => {
        installs = Math.max(0, installs - 1);
        offResize();
        if (followOnScroll) dom.viewport.removeEventListener("scroll", syncHeaderFollow);
        dom.root.style.removeProperty("--vlist-table-x");
        dom.root.style.removeProperty("--vlist-table-max-x");
        dom.root.style.removeProperty("--vlist-table-gutter");
        localHeader?.destroy();
        if (tableHeader === localHeader) tableHeader = null;
        localRenderer?.destroy();
        if (tableRenderer === localRenderer) tableRenderer = null;
        dom.content.style.minWidth = "";
        dom.root.classList.remove(
          `${classPrefix}--table`,
          `${classPrefix}--table-row-borders`,
          `${classPrefix}--table-col-borders`,
        );
        const rootAttrs = ["role", "aria-colcount", "aria-rowcount", "tabindex"];
        for (let i = 0; i < rootAttrs.length; i++) {
          dom.root.removeAttribute(rootAttrs[i]!);
        }
        dom.viewport.removeAttribute("role");
        dom.content.removeAttribute("role");
        // Put the name back where core wrote it, for the same reason it moved.
        if (movedAriaLabel !== null) {
          dom.content.setAttribute("aria-label", movedAriaLabel);
          dom.root.removeAttribute("aria-label");
        }
      });
    },

    hooks: {
      onResize: resizeColumns,
    },

    destroy(): void {
      if (installs > 0) return;
      tableHeader?.destroy();
      tableHeader = null;
      tableRenderer?.destroy();
      tableRenderer = null;
      storedCtx = null;
    },
  };

  // One call, and nothing else. Features wrap hooks here, before compile.
  config.features?.forEach((feature) => feature.attach(plugin));

  return plugin;
}
