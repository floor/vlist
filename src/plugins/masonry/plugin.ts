/**
 * vlist — Masonry Plugin
 *
 * Switches from list layout to masonry/Pinterest-style layout with
 * shortest-lane placement. Each item is positioned in the shortest
 * column, creating an organic packed layout.
 *
 * Priority 10 — runs before selection (50) so layout is ready.
 *
 * Restrictions:
 * - Cannot be combined with grid, table or autosize plugins
 * - Cannot be combined with reverse: true
 */

import type { VListItem } from "../../types";
import type { VListPlugin, PluginContext, ResolvedConfig } from "../../core/types";
import type { EngineState } from "../../core/state";
import { createScrollPaddingReader } from "../../utils/scroll-padding";
import { applyScrollBehavior } from "../../utils/apply-scroll-behavior";
import { createMasonryLayout } from "./layout";
import { createMasonryRenderer, type MasonryRenderer } from "./renderer";
import type { MasonryLayout } from "./types";
import type { ItemPlacement } from "./types";

// =============================================================================
// Config
// =============================================================================

export interface MasonryPluginConfig {
  columns: number;
  gap?: number;
  /**
   * Optional size function for responsive sizing relative to column width.
   * If omitted, reads sizes from the main config's item.height/width.
   */
  size?: (index: number, context: MasonryContext) => number;
}

export interface MasonryContext {
  columnWidth: number;
  columns: number;
  gap: number;
  containerWidth: number;
}

// =============================================================================
// Constants
// =============================================================================

const OVERSCAN_PX_PER_UNIT = 100;
const EMPTY_ID_SET: Set<string | number> = new Set();

// =============================================================================
// Factory
// =============================================================================

/** Methods the masonry plugin adds to the list instance. */
export interface MasonryMethods {
  /** The current masonry layout. */
  getMasonryLayout(): MasonryLayout;
  /** Change columns or gap at runtime. */
  updateMasonry(config: Partial<MasonryPluginConfig>): void;
}

export function masonry<T extends VListItem = VListItem>(
  config: MasonryPluginConfig,
): VListPlugin<T, MasonryMethods> {
  if (!config.columns || config.columns < 1) {
    throw new Error("[vlist] masonry: columns must be >= 1");
  }

  let layout: MasonryLayout;
  let renderer: MasonryRenderer<T> | null = null;
  // One plugin object can be installed on a replacement list before the old
  // list is destroyed. Only the install that still owns the closure may clear it.
  let installs = 0;
  let engineState: EngineState;
  let scroll: PluginContext<T>["scroll"];
  let lastOrigin = 0;
  let storedCtx: PluginContext<T> | null = null;
  let isX: boolean;
  let classPrefix: string;
  let overscanPx: number;
  let cachedPlacements: ItemPlacement[] = [];

  let lastScrollPosition = -1;
  let lastContainerSize = -1;
  let forceNextRender = true;
  let lastLayoutTotal = -1;
  let lastContentTotalSize = -1;

  // Padding offsets (set in setup from resolved config)
  let crossPadTotal = 0;
  let crossPadStart = 0;
  let mainPadStart = 0;
  let mainPadEnd = 0;

  // Reusable masonry context for size function
  const masonryCtx: MasonryContext = {
    columnWidth: 0,
    columns: 0,
    gap: 0,
    containerWidth: 0,
  };

  // Persistent getItem closure — avoids per-render allocation
  let cachedItems: readonly T[] = [];
  const getItem = (index: number): T | undefined =>
    loadedItemFn ? loadedItemFn(index) : cachedItems[index];

  // Selection method references (resolved lazily)
  let selectedIdsGetter: (() => Set<string | number>) | null = null;
  let focusedIndexGetter: (() => number) | null = null;
  let selectionResolved = false;

  // Listbox semantics, resolved on the render path: masonry sets up at
  // priority 10, before a11y (55) and selection (50). Both of those call
  // enableListbox(), which marks the content element; `_getSelectedIds` is
  // only published by selection().
  let interactive: boolean | null = null;

  function resolveSelectionMethods(): void {
    if (selectionResolved || !storedCtx) return;
    selectionResolved = true;
    selectedIdsGetter = (storedCtx.hooks.get("_getSelectedIds") as (() => Set<string | number>)) ?? null;
    focusedIndexGetter = (storedCtx.hooks.get("_getFocusedIndex") as (() => number)) ?? null;
  }

  function resolveInteractive(): boolean {
    if (interactive !== null) return interactive;
    if (!storedCtx) return false;
    interactive = storedCtx.dom.content.getAttribute("role") === "listbox";
    return interactive;
  }

  // ── Per-lane navigation index ──
  let laneItems: number[][] = [];
  let itemLanePos: Int32Array = new Int32Array(0);
  let laneYCenters: Float64Array[] = [];
  let getItemLaneFn: ((i: number) => number) | null = null;
  let getItemYFn: ((i: number) => number) | null = null;
  let getItemHFn: ((i: number) => number) | null = null;
  let isGroupHeaderFn: ((i: number) => boolean) | null = null;
  let navFnsResolved = false;
  let laneIndexDirty = true;

  // data() leaves the raw items array empty — it replaces the accessors, not the
  // array — so rendering from cachedItems drew nothing at all while the layout,
  // which counts engineState.totalItems, reported a full content height. It is
  // registered in data()'s own setup, which runs after this plugin's (priority
  // 20 against 10), so it cannot be read during setup. Latched only once found,
  // because a plugin may register late.
  let loadedItemFn: ((index: number) => T | undefined) | null = null;
  let loadedItemResolved = false;

  function resolveLoadedItemFn(): void {
    if (loadedItemResolved || !storedCtx) return;
    loadedItemFn = (storedCtx.hooks.get("_getLoadedItem") as typeof loadedItemFn) ?? null;
    if (loadedItemFn) loadedItemResolved = true;
  }

  function resolveNavFns(): void {
    if (navFnsResolved || !storedCtx) return;
    getItemLaneFn = (storedCtx.hooks.get("_getItemLane") as typeof getItemLaneFn) ?? null;
    getItemYFn = (storedCtx.hooks.get("_getItemY") as typeof getItemYFn) ?? null;
    getItemHFn = (storedCtx.hooks.get("_getItemH") as typeof getItemHFn) ?? null;
    isGroupHeaderFn = (storedCtx.hooks.get("_isGroupHeader") as typeof isGroupHeaderFn) ?? null;
    if (getItemLaneFn || isGroupHeaderFn) navFnsResolved = true;
  }

  function rebuildLaneIndex(): void {
    resolveNavFns();
    const cols = layout.columns;
    const useGroups = !!getItemLaneFn;

    if (useGroups) {
      const total = engineState.totalItems;
      laneItems = new Array(cols);
      for (let c = 0; c < cols; c++) laneItems[c] = [];
      if (itemLanePos.length < total) itemLanePos = new Int32Array(total);

      for (let i = 0; i < total; i++) {
        if (isGroupHeaderFn?.(i)) continue;
        const lane = getItemLaneFn!(i);
        if (lane < 0 || lane >= cols) continue;
        itemLanePos[i] = laneItems[lane]!.length;
        laneItems[lane]!.push(i);
      }
    } else {
      const total = cachedPlacements.length;
      laneItems = new Array(cols);
      for (let c = 0; c < cols; c++) laneItems[c] = [];
      if (itemLanePos.length < total) itemLanePos = new Int32Array(total);

      for (let i = 0; i < total; i++) {
        const p = cachedPlacements[i]!;
        itemLanePos[i] = laneItems[p.lane]!.length;
        laneItems[p.lane]!.push(i);
      }
    }

    laneYCenters = new Array(cols);
    for (let c = 0; c < cols; c++) {
      const items = laneItems[c]!;
      const yc = new Float64Array(items.length);
      for (let j = 0; j < items.length; j++) {
        const idx = items[j]!;
        if (useGroups && getItemYFn && getItemHFn) {
          const y = getItemYFn(idx);
          const h = getItemHFn(idx);
          yc[j] = y >= 0 ? y + (h > 0 ? h * 0.5 : 0) : 0;
        } else {
          const p = cachedPlacements[idx]!;
          yc[j] = p.y + p.size * 0.5;
        }
      }
      laneYCenters[c] = yc;
    }
  }

  function bsNearest(arr: Float64Array, target: number): number {
    const len = arr.length;
    if (!len) return -1;
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(arr[lo - 1]! - target) <= Math.abs(arr[lo]! - target)) {
      return lo - 1;
    }
    return lo;
  }

  function navigate(currentIndex: number, key: string, _total: number): number {
    if (laneIndexDirty) {
      rebuildLaneIndex();
      laneIndexDirty = false;
    }
    const useGroups = !!getItemLaneFn;
    let lane: number;
    let posInLane: number;

    if (useGroups) {
      if (isGroupHeaderFn?.(currentIndex)) return currentIndex;
      lane = getItemLaneFn!(currentIndex);
      if (lane < 0) return currentIndex;
      posInLane = itemLanePos[currentIndex]!;
    } else {
      const placement = cachedPlacements[currentIndex];
      if (!placement) return currentIndex;
      lane = placement.lane;
      posInLane = itemLanePos[currentIndex]!;
    }

    const cols = layout.columns;
    const myLane = laneItems[lane]!;

    const k = isX
      ? key === "ArrowDown" ? "ArrowRight"
        : key === "ArrowUp" ? "ArrowLeft"
        : key === "ArrowRight" ? "ArrowDown"
        : key === "ArrowLeft" ? "ArrowUp"
        : key
      : key;

    switch (k) {
      case "ArrowDown":
        if (posInLane + 1 < myLane.length) return myLane[posInLane + 1]!;
        return currentIndex;
      case "ArrowUp":
        if (posInLane > 0) return myLane[posInLane - 1]!;
        return currentIndex;
      case "ArrowRight": {
        if (lane >= cols - 1) return currentIndex;
        const targetLane = lane + 1;
        const targetItems = laneItems[targetLane]!;
        if (!targetItems.length) return currentIndex;
        const pos = bsNearest(laneYCenters[targetLane]!, laneYCenters[lane]?.[posInLane] ?? 0);
        return pos >= 0 ? targetItems[pos]! : currentIndex;
      }
      case "ArrowLeft": {
        if (lane <= 0) return currentIndex;
        const targetLane = lane - 1;
        const targetItems = laneItems[targetLane]!;
        if (!targetItems.length) return currentIndex;
        const pos = bsNearest(laneYCenters[targetLane]!, laneYCenters[lane]?.[posInLane] ?? 0);
        return pos >= 0 ? targetItems[pos]! : currentIndex;
      }
      case "Home":
        return 0;
      case "End": {
        const lastLane = laneItems[cols - 1]!;
        return lastLane.length > 0 ? lastLane[lastLane.length - 1]! : currentIndex;
      }
      case "PageDown": {
        const containerSize = engineState.containerSize;
        const p = useGroups ? null : cachedPlacements[currentIndex];
        const itemSize = p && p.size > 0 ? p.size : 150;
        const jump = Math.max(1, Math.floor(containerSize / itemSize));
        const target = Math.min(posInLane + jump, myLane.length - 1);
        return myLane[target]!;
      }
      case "PageUp": {
        const containerSize = engineState.containerSize;
        const p = useGroups ? null : cachedPlacements[currentIndex];
        const itemSize = p && p.size > 0 ? p.size : 150;
        const jump = Math.max(1, Math.floor(containerSize / itemSize));
        const target = Math.max(0, posInLane - jump);
        return myLane[target]!;
      }
    }
    return currentIndex;
  }

  let rawSizeSpec: number | ((index: number, ...args: unknown[]) => number) | null = null;

  function getSizeFn(): (index: number) => number {
    if (config.size) {
      return (index: number): number => config.size!(index, masonryCtx);
    }
    if (rawSizeSpec !== null && typeof rawSizeSpec === "function") {
      return (index: number): number => (rawSizeSpec as Function)(index, masonryCtx);
    }
    return (index: number): number => storedCtx!.sizes.cache.getSize(index);
  }

  function updateMasonryContext(): void {
    const cols = layout.columns;
    const g = layout.gap;
    masonryCtx.containerWidth = layout.containerSize;
    masonryCtx.columns = cols;
    masonryCtx.gap = g;
    masonryCtx.columnWidth = Math.max(0, (layout.containerSize - (cols - 1) * g) / cols);
  }

  function calculateLayout(): void {
    if (!storedCtx) return;

    updateMasonryContext();
    const totalItems = engineState.totalItems;
    cachedPlacements = layout.calculateLayout(totalItems, getSizeFn());
    lastLayoutTotal = totalItems;
    laneIndexDirty = true;

    syncContentSize();
  }

  // RFC-012: route content sizing through the engine so a logical handler sizes
  // the content itself. At setup the core's handler does not exist yet, so this
  // writes the full physical size; the first render re-syncs once the handler is
  // installed (masonryRenderIfNeeded clears the guard while forceNextRender holds).
  function syncContentSize(): void {
    if (!storedCtx) return;
    const totalSize = layout.getTotalSize(cachedPlacements) + mainPadEnd;
    if (totalSize === lastContentTotalSize) return;
    lastContentTotalSize = totalSize;
    storedCtx.render.contentSize(totalSize);
  }

  function masonryRenderIfNeeded(): void {
    if (engineState.destroyed || !storedCtx || !renderer) return;

    // Recalculate layout if data changed
    if (engineState.totalItems !== lastLayoutTotal) {
      calculateLayout();
    }

    // The initial render is the first point at which the core's handler exists,
    // so re-size content through it (setup sized against the native path).
    if (forceNextRender) {
      lastContentTotalSize = -1;
      syncContentSize();
    }

    resolveSelectionMethods();
    resolveLoadedItemFn();

    const origin = scroll.getRenderOrigin();
    const scrollPosition = scroll.getPixelEquivalent();
    const containerSize = engineState.containerSize;

    if (!forceNextRender && scrollPosition === lastScrollPosition && containerSize === lastContainerSize && origin === lastOrigin) {
      return;
    }
    lastScrollPosition = scrollPosition;
    lastContainerSize = containerSize;
    forceNextRender = false;

    if (containerSize <= 0) return;

    const mainAxisStart = Math.max(0, scrollPosition - overscanPx);
    const mainAxisEnd = scrollPosition + containerSize + overscanPx;

    const visiblePlacements = layout.getVisibleItems(cachedPlacements, mainAxisStart, mainAxisEnd);

    const selectedIds = selectedIdsGetter?.() ?? EMPTY_ID_SET;
    const focusedIndex = focusedIndexGetter?.() ?? -1;

    cachedItems = storedCtx.items.all();

    renderer.render(getItem, visiblePlacements, selectedIds, focusedIndex, origin);
    lastOrigin = origin;

    // Update engine state for other plugins
    const vLen = visiblePlacements.length;
    const firstIndex = vLen > 0 ? visiblePlacements[0]!.index : 0;
    const lastIndex = vLen > 0 ? visiblePlacements[vLen - 1]!.index : 0;

    engineState.prevRangeStart = firstIndex;
    engineState.prevRangeEnd = lastIndex;
    engineState.renderPending = false;

    // Fill EngineState buffers for plugins that read them
    const count = Math.min(vLen, engineState.capacity);
    engineState.visibleCount = count;
    engineState.startIndex = firstIndex;
    for (let i = 0; i < count; i++) {
      const p = visiblePlacements[i]!;
      engineState.visibleIndices[i] = p.index;
      engineState.visibleOffsets[i] = p.y;
      engineState.visibleSizes[i] = p.size;
    }
  }

  function masonryForceRender(): void {
    if (engineState.destroyed) return;
    const previousSize = lastContentTotalSize;
    lastContentTotalSize = -1;
    calculateLayout();
    engineState.prevRangeStart = -1;
    engineState.prevRangeEnd = -1;
    engineState.renderPending = true;
    forceNextRender = true;
    if (lastContentTotalSize < previousSize) scroll.to(scroll.getPixelEquivalent());
    masonryRenderIfNeeded();
  }

  return {
    name: "masonry",
    priority: 10,
    // autosize measures items, but this plugin places them from the size
    // cache it is handed at layout time; the measurement never reaches the
    // placements, and getMeasuredCount() stays 0.
    conflicts: ["grid", "table", "autosize"],

    validateConfig(config: ResolvedConfig): void {
      if (config.reverse) {
        throw new Error("[vlist] masonry: cannot be combined with reverse mode");
      }
    },

    setup(ctx: PluginContext<T>): void {
      installs++;
      scroll = ctx.scroll;
      storedCtx = ctx;
      engineState = ctx.getState();
      rawSizeSpec = ctx.sizes.rawSpec;

      // Placements are a snapshot: invalidating one size leaves the placement
      // it was built from stale, so there is no per-item re-read to offer.
      ctx.hooks.method("_itemRemeasureSupported", (): boolean => false);
      isX = ctx.config.axis.primary === "x";
      classPrefix = ctx.config.classPrefix;
      overscanPx = ctx.config.overscan * OVERSCAN_PX_PER_UNIT;

      crossPadTotal = ctx.config.crossAxisPadding;
      crossPadStart = ctx.config.crossPadStart;
      mainPadStart = ctx.config.startPadding;
      mainPadEnd = ctx.config.endPadding;
      const containerCrossSize = engineState.crossSize - crossPadTotal;

      layout = createMasonryLayout({
        columns: config.columns,
        gap: config.gap ?? 0,
        containerSize: containerCrossSize,
        crossOffset: crossPadStart,
        mainOffset: mainPadStart,
      });

      renderer = createMasonryRenderer<T>(
        ctx.dom.content,
        ctx.template,
        classPrefix,
        isX,
        () => engineState.totalItems,
        ctx.config.idPrefix,
        undefined,
        resolveInteractive,
        scroll.getRenderOrigin,
      );

      ctx.dom.root.classList.add(`${classPrefix}--masonry`);

      // page() keeps a band of the window clear at each end. Masonry replaces
      // page's scroll computations, so it folds the band into its own;
      // without page it reads zero and the geometry is unchanged.
      const readScrollPadding = createScrollPaddingReader(ctx);

      // Replace render pipeline
      ctx.render.setFn(masonryRenderIfNeeded, masonryForceRender);

      // Initial layout
      calculateLayout();

      // ── Public methods ─────────────────────────────────────────

      ctx.hooks.method("getMasonryLayout", () => layout);

      ctx.hooks.method("updateMasonry", (newConfig: Partial<MasonryPluginConfig>) => {
        if (newConfig.columns !== undefined && newConfig.columns < 1) {
          throw new Error("[vlist] updateMasonry: columns must be >= 1");
        }
        if (newConfig.gap !== undefined && newConfig.gap < 0) {
          throw new Error("[vlist] updateMasonry: gap must be >= 0");
        }
        const updates: Partial<{ columns: number; gap: number }> = {};
        if (newConfig.columns !== undefined) updates.columns = newConfig.columns;
        if (newConfig.gap !== undefined) updates.gap = newConfig.gap;
        const position = scroll.getPixelEquivalent();
        const anchor = cachedPlacements.find(p => p.y + p.size > position);
        const offset = anchor ? position - anchor.y : 0;
        layout.update(updates);
        if (ctx.hooks.get("_isGroupHeader")) {
          ctx.render.force();
          return;
        }
        renderer?.clear();
        masonryForceRender();
        if (anchor) {
          scroll.to(cachedPlacements[anchor.index]!.y + offset);
        }
      });

      // scrollToIndex: map item index to its placement position
      // Core owns the public method: it holds a scroll requested before the
      // total is known, clamps the index and resolves the options, then calls
      // this hook. Returning false falls back to the core implementation.
      ctx.scroll.setToIndexFn((
        index: number,
        align: string,
        behavior?: string,
        duration?: number,
        easing?: (t: number) => number,
      ): void | false => {
        const placement = cachedPlacements[index];
        if (!placement) return false;


        const containerSize = engineState.containerSize;
        const totalSize = layout.getTotalSize(cachedPlacements) + mainPadEnd;
        const maxScroll = Math.max(0, totalSize - containerSize);
        const pagePad = readScrollPadding();

        let pos = placement.y - pagePad.start;
        if (align === "center") {
          pos = placement.y - pagePad.start
            - (containerSize - pagePad.start - pagePad.end - placement.size) / 2;
        } else if (align === "end") {
          pos = placement.y - containerSize + placement.size + pagePad.end;
          if (index >= engineState.totalItems - 1 && placement.y + placement.size > maxScroll) {
            pos = maxScroll + pagePad.end;
          }
        }
        const minPos = pagePad.start > 0 ? -pagePad.start : 0;
        pos = Math.max(minPos, Math.min(pos, maxScroll + pagePad.end));

        applyScrollBehavior(ctx.scroll, pos, behavior, duration, easing);
      });

      // Placement-based scroll into view (used by selection focus)
      ctx.hooks.method("_scrollItemIntoView", (index: number): void => {
        const placement = cachedPlacements[index];
        if (!placement) return;

        const scrollPos = scroll.getPixelEquivalent();
        const containerSize = engineState.containerSize;
        const totalSize = layout.getTotalSize(cachedPlacements) + mainPadEnd;
        const maxScroll = Math.max(0, totalSize - containerSize);
        const pagePad = readScrollPadding();
        const padStart = mainPadStart + pagePad.start;
        const padEnd = mainPadEnd + pagePad.end;
        const itemTop = placement.y;
        const itemBottom = itemTop + placement.size;
        // page() scrolls the window, so the list may legitimately sit below the
        // viewport top by the start band. Without page the floor stays 0.
        const minPos = pagePad.start > 0 ? -pagePad.start : 0;

        if (itemTop - padStart < scrollPos) {
          ctx.scroll.to(Math.max(minPos, itemTop - padStart));
        } else if (itemBottom + padEnd > scrollPos + containerSize) {
          const lastLane = laneItems[layout.columns - 1];
          const isEndTarget = lastLane && lastLane.length > 0 && index === lastLane[lastLane.length - 1];
          if (isEndTarget && itemTop >= maxScroll) {
            ctx.scroll.to(maxScroll + pagePad.end);
          } else {
            ctx.scroll.to(Math.min(itemBottom + padEnd - containerSize, maxScroll + pagePad.end));
          }
        }
      });

      // ── Lane-aware 2D keyboard navigation ─────────────────────

      ctx.nav.set({
        total: () => engineState.totalItems,
        navigate,
      });

      // ── Cleanup ────────────────────────────────────────────────

      const localRenderer = renderer;
      ctx.hooks.onDestroy(() => {
        installs = Math.max(0, installs - 1);
        localRenderer?.destroy();
        if (renderer === localRenderer) renderer = null;
        if (installs === 0) interactive = null;
        ctx.dom.root.classList.remove(`${classPrefix}--masonry`);
      });
    },

    hooks: {
      onResize(_width: number, _height: number): void {
        if (!layout || !storedCtx) return;

        const newCross = engineState.crossSize - crossPadTotal;
        if (Math.abs(newCross - layout.containerSize) < 1) return;

        layout.update({ containerSize: newCross });
        renderer?.clear();
        masonryForceRender();
      },

      onIdle(): void {
        renderer?.sortDOM();
      },
    },

    destroy(): void {
      if (installs > 0) return;
      renderer?.destroy();
      renderer = null;
      cachedPlacements = [];
      interactive = null;
      storedCtx = null;
    },
  };
}
