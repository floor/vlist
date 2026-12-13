/**
 * vlist/table — columnPin() feature
 *
 * Freezes columns to the left or right edge of the table so horizontal
 * scrolling does not move them. Partitioned as:
 *   [...leftPinned, ...unpinned, ...rightPinned]
 *
 * Unpinning a column returns it to its original unpinned relative position.
 * Mounted only through `table({ features: [columnPin()] })`. The body of this
 * module is not imported by `table()`, so a plain table pays nothing for it.
 * `TableColumn.pin` is ignored unless this feature is in that array.
 */

import type { VListItem } from "../../types";
import type { VListPlugin } from "../../core/types";
import type { TableColumn, TableLayout, ColumnPinEvent, ColumnResizeEvent } from "./types";
import type { TableFeature } from "./feature";
import { syncTableScrollRange, tableScrollTimeline } from "./timeline";

// =============================================================================
// Types
// =============================================================================

export interface ColumnPinConfig {
  /** Initial pin state by column key (overrides or supplements TableColumn.pin) */
  pins?: Record<string, "left" | "right">;
}

/** Methods the columnPin plugin adds to the list instance. */
export interface ColumnPinMethods {
/**
   * Pin a column to the left or right edge, or unpin it (`null`) to restore
   * its original unpinned position. Present on the list when `columnPin()`
   * is in `table({ features })`.
   */
  setColumnPin(keyOrIndex: string | number, pin: "left" | "right" | null): void;

  /** Current pinned columns keyed by column key. */
  getColumnPins(): Record<string, "left" | "right">;
}

interface StampableCell extends HTMLElement {
  _pinStamp?: number;
}

// =============================================================================
// Factory
// =============================================================================

/**
 * Pin columns to the left or right edge.
 *
 * Pass the result to `table({ features: [columnPin()] })`. On its own it
 * mounts nothing, and `TableColumn.pin` does nothing without it. A feature
 * listed earlier can read pin state after setup: the state is published on
 * `_getColumnPinState` and resolved when that hook is read, not when the
 * earlier feature's `attach` runs.
 *
 * Commit, resize, and after-scroll are wrapped here, on the plugin object,
 * before `table()` returns. Those wrappers are not part of a plain table.
 */
export function columnPin<T extends VListItem = VListItem>(
  config?: ColumnPinConfig,
): TableFeature<T, ColumnPinMethods> {
  let syncBodyFn: (() => void) | null = null;
  let syncLayoutFn: (() => void) | null = null;

  return {
    name: "columnPin",

    attach(plugin: VListPlugin<T>): void {
      const hooks = plugin.hooks ?? {};
      plugin.hooks = hooks;
      const prevCommit = hooks.onCommit;
      const prevResize = hooks.onResize;
      hooks.onCommit = (state): void => {
        prevCommit?.(state);
        syncBodyFn?.();
      };
      // A resize changes column offsets, so the sticky body offsets are
      // re-applied. Body cells stay sticky. Header cells are outside the
      // viewport, so a scroll timeline counter-moves them, or the fallback
      // below writes their offsets when that timeline is missing.
      hooks.onResize = (width: number, height: number): void => {
        prevResize?.(width, height);
        syncLayoutFn?.();
      };

      const prevSetup = plugin.setup;
      plugin.setup = (ctx): void => {
        prevSetup?.call(plugin, ctx);
        const layout = ctx.hooks.get("_getTableLayout")?.() as TableLayout<T> | null | undefined;
        if (!layout) {
          throw new Error("[vlist] columnPin: no layout");
        }
        mount(ctx, layout);
      };
    },
  };

  function mount(ctx: Parameters<NonNullable<VListPlugin<T>["setup"]>>[0], layout: TableLayout<T>): void {
      const baseUpdateColumns = ctx.hooks.get("updateColumns") as
        | ((columns: TableColumn<T>[]) => void)
        | undefined;

      if (!baseUpdateColumns) {
        throw new Error("[vlist] columnPin: no columns");
      }

      const { dom, emitter } = ctx;
      const { classPrefix } = ctx.config;

      const rootPinnedClass = `${classPrefix}--table-pinned`;
      const hdrPinLeftClass = `${classPrefix}-table-header-cell--pin-left`;
      const hdrPinLeftLastClass = `${classPrefix}-table-header-cell--pin-left-last`;
      const hdrPinRightClass = `${classPrefix}-table-header-cell--pin-right`;
      const hdrPinRightFirstClass = `${classPrefix}-table-header-cell--pin-right-first`;
      const cellPinLeftClass = `${classPrefix}-table-cell--pin-left`;
      const cellPinLeftLastClass = `${classPrefix}-table-cell--pin-left-last`;
      const cellPinRightClass = `${classPrefix}-table-cell--pin-right`;
      const cellPinRightFirstClass = `${classPrefix}-table-cell--pin-right-first`;

      // Canonical unpinned column definitions in their original relative order
      let baseColumns: TableColumn<T>[] = [];
      let leftOrder: string[] = [];
      let rightOrder: string[] = [];
      let pins: Record<string, "left" | "right"> = {};
      let pinVersion = 1;
      let internalUpdate = false;
      let pendingExternalSync = false;
      let inSetup = true;

      const initFromColumns = (
        cols: readonly TableColumn<T>[],
        overridePins?: Record<string, "left" | "right">,
      ): void => {
        baseColumns = [];
        leftOrder = [];
        rightOrder = [];
        pins = {};
        for (let i = 0; i < cols.length; i++) {
          const col = cols[i]!;
          baseColumns.push(col);
          const side = overridePins?.[col.key] ?? col.pin;
          if (side === "left") {
            leftOrder.push(col.key);
            pins[col.key] = "left";
          } else if (side === "right") {
            rightOrder.push(col.key);
            pins[col.key] = "right";
          }
        }
      };

      const findBaseCol = (key: string): TableColumn<T> | undefined => {
        for (let i = 0; i < baseColumns.length; i++) {
          if (baseColumns[i]!.key === key) return baseColumns[i]!;
        }
        return undefined;
      };

      const buildOrderedColumns = (): TableColumn<T>[] => {
        const ordered: TableColumn<T>[] = [];
        for (let i = 0; i < leftOrder.length; i++) {
          const col = findBaseCol(leftOrder[i]!);
          if (col) ordered.push({ ...col, pin: "left" });
        }
        for (let i = 0; i < baseColumns.length; i++) {
          const col = baseColumns[i]!;
          if (!pins[col.key]) {
            const copy = { ...col };
            delete copy.pin;
            ordered.push(copy);
          }
        }
        for (let i = 0; i < rightOrder.length; i++) {
          const col = findBaseCol(rightOrder[i]!);
          if (col) ordered.push({ ...col, pin: "right" });
        }
        return ordered;
      };

      const getPinWidths = (): { leftWidth: number; rightWidth: number } => {
        const cols = layout.columns;
        const leftCount = leftOrder.length;
        const rightCount = rightOrder.length;
        let leftWidth = 0;
        let rightWidth = 0;
        for (let i = 0; i < leftCount && i < cols.length; i++) {
          leftWidth += cols[i]!.width;
        }
        for (let i = Math.max(0, cols.length - rightCount); i < cols.length; i++) {
          rightWidth += cols[i]!.width;
        }
        return { leftWidth, rightWidth };
      };

      let lastLeftOffset = NaN;

      const paging = dom.root.classList.contains(`${classPrefix}--page`);
      const room = (): number =>
        Math.max(0, layout.totalWidth - (dom.viewport.clientWidth || ctx.getState().crossSize));
      // Same read as the table arrow keys: direction is fixed once the viewport exists.
      const crossRTL = getComputedStyle(dom.viewport).direction === "rtl";

      const movePageScroll = (intoViewport: boolean): void => {
        const from = paging ? (intoViewport ? scrollX : dom.viewport.scrollLeft) : 0;
        if (paging && !intoViewport) dom.viewport.scrollLeft = 0;
        dom.root.classList.toggle(rootPinnedClass, intoViewport);
        // Pinning toggles overflow-x, which changes the live scroll range.
        syncTableScrollRange(dom.root, dom.viewport);
        if (paging && !intoViewport) {
          // The fallback translate is inline. An inactive timeline computes
          // none on its own; this clears a translate the fallback wrote.
          const strip = dom.root.querySelector<HTMLElement>(`.${classPrefix}-table-header-scroll`);
          if (strip) strip.style.transform = "";
        }
        if (!paging) return;
        if (intoViewport) dom.viewport.scrollLeft = Math.min(room(), Math.max(0, from));
        if (from) scrollTo(intoViewport ? 0 : from, scrollY);
      };

      /**
       * Whether pins exist at all decides how the cross axis scrolls on a page
       * table. Body cells are sticky. Header cells are not: they sit outside
       * the viewport.
       */
      const syncPinPresence = (): void => {
        const hasPins = leftOrder.length > 0 || rightOrder.length > 0;
        const wasPinned = !Number.isNaN(lastLeftOffset);
        if (!hasPins) {
          if (wasPinned) movePageScroll(false);
          lastLeftOffset = NaN;
          return;
        }
        if (!wasPinned) movePageScroll(true);
        lastLeftOffset = 0;
      };

      const applyCellPinState = (
        cell: HTMLElement,
        colIndex: number,
        totalCols: number,
        leftCount: number,
        rightCount: number,
        isHeader: boolean,
      ): void => {
        const isLeft = colIndex < leftCount;
        const isRight = rightCount > 0 && colIndex >= totalCols - rightCount;
        const isLeftLast = isLeft && colIndex === leftCount - 1;
        const isRightFirst = isRight && colIndex === totalCols - rightCount;

        const wasPinned = cell.dataset.pin;
        cell.classList.toggle(isHeader ? hdrPinLeftClass : cellPinLeftClass, isLeft);
        cell.classList.toggle(isHeader ? hdrPinLeftLastClass : cellPinLeftLastClass, isLeftLast);
        cell.classList.toggle(isHeader ? hdrPinRightClass : cellPinRightClass, isRight);
        cell.classList.toggle(isHeader ? hdrPinRightFirstClass : cellPinRightFirstClass, isRightFirst);

        // Body cells stick at the column's own offset inside the viewport.
        // Header cells are siblings of that viewport, so sticky cannot hold
        // them: the scroll timeline counter-moves them, and the fallback
        // writes --vlist-table-pin-left / --vlist-table-pin-right.
        const col = layout.columns[colIndex];
        if (isHeader) {
          if (wasPinned && !isLeft && !isRight) {
            cell.style.position = "";
            cell.style.left = "";
            cell.style.right = "";
          }
        } else if (isLeft) {
          cell.style.position = "sticky";
          cell.style.left = `${col ? col.offset : 0}px`;
          cell.style.right = "";
        } else if (isRight) {
          const right = col ? Math.max(0, layout.totalWidth - (col.offset + col.width)) : 0;
          cell.style.position = "sticky";
          cell.style.right = `${right}px`;
          cell.style.left = "";
        } else if (wasPinned) {
          cell.style.position = "";
          cell.style.left = "";
          cell.style.right = "";
        }

        if (isLeft) cell.dataset.pin = "left";
        else if (isRight) cell.dataset.pin = "right";
        else delete cell.dataset.pin;
      };

      const syncHeaderPinClasses = (): void => {
        const headerScroll = dom.root.querySelector<HTMLElement>(
          `.${classPrefix}-table-header-scroll`,
        );
        if (!headerScroll) return;
        const children = headerScroll.children;
        const totalCols = layout.columns.length;
        const leftCount = leftOrder.length;
        const rightCount = rightOrder.length;
        for (let i = 0; i < children.length; i++) {
          applyCellPinState(
            children[i] as HTMLElement,
            i,
            totalCols,
            leftCount,
            rightCount,
            true,
          );
        }
      };

      const syncBodyPinClasses = (): void => {
        const rows = dom.content.children;
        const totalCols = layout.columns.length;
        const leftCount = leftOrder.length;
        const rightCount = rightOrder.length;

        for (let r = 0; r < rows.length; r++) {
          const row = rows[r] as HTMLElement;
          if (row.getAttribute("role") === "presentation") continue;
          const cells = row.children;
          const firstCell = cells[0] as StampableCell | undefined;
          if (!firstCell || firstCell._pinStamp === pinVersion) continue;
          firstCell._pinStamp = pinVersion;
          for (let c = 0; c < cells.length; c++) {
            applyCellPinState(
              cells[c] as HTMLElement,
              c,
              totalCols,
              leftCount,
              rightCount,
              false,
            );
          }
        }
      };

      // Header pin offsets for engines without the scroll timeline. LTR runs
      // left 0 → +max and right -max → 0. RTL scrollLeft runs 0 → -max, and
      // those keyframes are the reverse, so left is max + scrollLeft and
      // right is scrollLeft. Body cells are not touched.
      const timelineSupported = tableScrollTimeline();
      let lastPinLeft = NaN;
      let lastPinRight = NaN;
      const syncHeaderPinOffsets = (): void => {
        if (timelineSupported) return;
        if (leftOrder.length === 0 && rightOrder.length === 0) {
          if (!Number.isNaN(lastPinLeft)) {
            dom.root.style.removeProperty("--vlist-table-pin-left");
            dom.root.style.removeProperty("--vlist-table-pin-right");
            lastPinLeft = NaN;
            lastPinRight = NaN;
          }
          return;
        }
        const left = dom.viewport.scrollLeft;
        const max = Math.max(0, dom.viewport.scrollWidth - dom.viewport.clientWidth);
        const pinLeft = crossRTL ? max + left : left;
        const pinRight = crossRTL ? left : left - max;
        if (pinLeft !== lastPinLeft) {
          lastPinLeft = pinLeft;
          dom.root.style.setProperty("--vlist-table-pin-left", `${pinLeft}px`);
        }
        if (pinRight !== lastPinRight) {
          lastPinRight = pinRight;
          dom.root.style.setProperty("--vlist-table-pin-right", `${pinRight}px`);
        }
      };

      const syncAllPins = (): void => {
        pinVersion++;
        syncHeaderPinClasses();
        syncBodyPinClasses();
        syncPinPresence();
        syncHeaderPinOffsets();
      };

      const applyPartition = (): void => {
        internalUpdate = true;
        try {
          baseUpdateColumns(buildOrderedColumns());
        } finally {
          internalUpdate = false;
        }
        syncAllPins();
      };

      // Intercept external list.updateColumns(newCols) via layout.updateColumns
      // (core/create.ts forbids registering a duplicate public method name)
      const origUpdateColumns = layout.updateColumns;
      layout.updateColumns = (newCols: TableColumn<T>[]): void => {
        if (!internalUpdate) {
          initFromColumns(newCols);
          newCols = buildOrderedColumns();
          pendingExternalSync = true;
        }
        origUpdateColumns(newCols);
      };

      // Wrap ctx.render.ifNeeded / force so standalone mock contexts without
      // createVList's commit hook runner still stamp body rows after rendering
      const origIfNeeded = ctx.render.ifNeeded;
      const origForce = ctx.render.force;
      ctx.render.ifNeeded = (): void => {
        origIfNeeded();
        syncBodyPinClasses();
      };
      ctx.render.force = (): void => {
        if (inSetup) return;
        origForce();
        if (pendingExternalSync) {
          pendingExternalSync = false;
          syncAllPins();
        } else {
          syncBodyPinClasses();
        }
      };

      // Initialize from existing table layout columns + optional plugin config
      const initialDefs: TableColumn<T>[] = [];
      for (let i = 0; i < layout.columns.length; i++) {
        initialDefs.push(layout.columns[i]!.def);
      }
      initFromColumns(initialDefs, config?.pins);

      if (leftOrder.length > 0 || rightOrder.length > 0) {
        applyPartition();
      } else {
        syncAllPins();
      }
      inSetup = false;

      syncBodyFn = (): void => {
        if (pendingExternalSync) {
          pendingExternalSync = false;
          syncAllPins();
        } else {
          syncBodyPinClasses();
        }
      };
      syncLayoutFn = syncAllPins;

      // ── Public Methods ──────────────────────────────────────────

      const removeFromArray = (arr: string[], key: string): void => {
        const idx = arr.indexOf(key);
        if (idx >= 0) arr.splice(idx, 1);
      };

      const getColumnPins = (): Record<string, "left" | "right"> => {
        const out: Record<string, "left" | "right"> = {};
        for (let i = 0; i < leftOrder.length; i++) out[leftOrder[i]!] = "left";
        for (let i = 0; i < rightOrder.length; i++) out[rightOrder[i]!] = "right";
        return out;
      };

      const setColumnPin = (
        keyOrIndex: string | number,
        pin: "left" | "right" | null,
      ): void => {
        const key =
          typeof keyOrIndex === "number"
            ? layout.columns[keyOrIndex]?.def.key
            : findBaseCol(keyOrIndex)?.key;
        if (!key) return;

        removeFromArray(leftOrder, key);
        removeFromArray(rightOrder, key);
        delete pins[key];

        if (pin === "left") {
          leftOrder.push(key);
          pins[key] = "left";
        } else if (pin === "right") {
          rightOrder.push(key);
          pins[key] = "right";
        }

        applyPartition();

        const order: string[] = [];
        let newIndex = -1;
        for (let i = 0; i < layout.columns.length; i++) {
          const k = layout.columns[i]!.def.key;
          order.push(k);
          if (k === key) newIndex = i;
        }

        emitter.emit("column:pin" as never, {
          key,
          index: newIndex,
          pin,
          pins: getColumnPins(),
          order,
        } as ColumnPinEvent as never);
      };

      ctx.hooks.method("setColumnPin", setColumnPin);
      ctx.hooks.method("getColumnPins", getColumnPins);
      ctx.hooks.method("_getColumnPinState", () => ({
        getBaseColumns: () => baseColumns,
        getLeftOrder: () => leftOrder,
        getRightOrder: () => rightOrder,
        getPins: getColumnPins,
        setColumnPin,
        syncAllPins,
      }));

      // ── Resize Listeners ────────────────────────────────────────
      // Column offsets move when the layout changes. A horizontal scroll
      // updates header pin variables only on the fallback path.

      const offResize = emitter.on("resize", () => syncAllPins());
      const offColResize = emitter.on(
        "column:resize" as never,
        ((ev: ColumnResizeEvent) => {
          for (let i = 0; i < baseColumns.length; i++) {
            if (baseColumns[i]!.key === ev.key) {
              baseColumns[i] = { ...baseColumns[i]!, width: ev.width };
              break;
            }
          }
          syncAllPins();
        }) as never,
      );

      // ── Header Focus Clearance & Keyboard Pin Shortcut ──────────

      const onRootFocusIn = (e: FocusEvent): void => {
        const target = e.target as HTMLElement | null;
        const cell = target?.closest<HTMLElement>(`.${classPrefix}-table-header-cell`);
        if (!cell) return;
        const key = cell.dataset.columnKey;
        if (!key || pins[key]) return;

        let col = undefined;
        for (let i = 0; i < layout.columns.length; i++) {
          if (layout.columns[i]!.def.key === key) {
            col = layout.columns[i]!;
            break;
          }
        }
        if (!col) return;

        const { leftWidth, rightWidth } = getPinWidths();
        const viewportWidth = dom.viewport.clientWidth || ctx.getState().crossSize;
        if (viewportWidth <= 0 || layout.totalWidth <= viewportWidth) return;

        const o = crossRTL ? room() : 0;
        const scrollLeft = dom.viewport.scrollLeft + o;
        const visibleStart = scrollLeft + leftWidth;
        const visibleEnd = scrollLeft + viewportWidth - rightWidth;

        let nextScroll = -1;
        if (col.offset < visibleStart) {
          nextScroll = Math.max(0, col.offset - leftWidth);
        } else if (col.offset + col.width > visibleEnd && visibleEnd > visibleStart) {
          nextScroll = Math.max(
            0,
            Math.min(col.offset - leftWidth, col.offset + col.width - (viewportWidth - rightWidth)),
          );
        }
        // Setting scrollLeft moves the scroller. Body cells are sticky.
        // Header cells follow from the scroll listener on the fallback path.
        if (nextScroll >= 0 && nextScroll !== scrollLeft) {
          dom.viewport.scrollLeft = nextScroll - o;
        }
      };

      const onRootKeyDownCapture = (e: KeyboardEvent): void => {
        if (!e.altKey || !e.shiftKey) return;
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;

        const target = e.target as HTMLElement | null;
        const cell = target?.closest<HTMLElement>(`.${classPrefix}-table-header-cell`);
        if (!cell) return;

        const key = cell.dataset.columnKey;
        if (!key) return;

        e.preventDefault();
        e.stopPropagation();

        const currentPin = pins[key] ?? null;
        const nextPin: "left" | "right" | null = currentPin
          ? null
          : e.key === "ArrowLeft"
            ? "left"
            : "right";

        setColumnPin(key, nextPin);

        const movedCell = dom.root.querySelector<HTMLElement>(
          `.${classPrefix}-table-header-cell[data-column-key="${key}"]`,
        );
        movedCell?.focus();
      };

      dom.root.addEventListener("focusin", onRootFocusIn);
      dom.root.addEventListener("keydown", onRootKeyDownCapture, true);

      dom.root.onwheel = (e: WheelEvent): void => {
        if (!paging || Number.isNaN(lastLeftOffset)) return;
        const next = Math.min(
          room(),
          Math.max(0, dom.viewport.scrollLeft + (e.shiftKey ? e.deltaX || e.deltaY : e.deltaX)),
        );
        if (next !== dom.viewport.scrollLeft) {
          dom.viewport.scrollLeft = next;
          e.preventDefault();
        }
      };

      if (!timelineSupported) {
        dom.viewport.addEventListener("scroll", syncHeaderPinOffsets, { passive: true });
      }

      // ── Cleanup ─────────────────────────────────────────────────

      ctx.hooks.onDestroy((): void => {
        dom.root.removeEventListener("focusin", onRootFocusIn);
        dom.root.removeEventListener("keydown", onRootKeyDownCapture, true);
        if (!timelineSupported) {
          dom.viewport.removeEventListener("scroll", syncHeaderPinOffsets);
        }
        dom.root.onwheel = null;
        offResize();
        offColResize();
        dom.root.classList.remove(rootPinnedClass);
        dom.root.style.removeProperty("--vlist-table-pin-left");
        dom.root.style.removeProperty("--vlist-table-pin-right");
        syncBodyFn = null;
        syncLayoutFn = null;
      });
  }
}
