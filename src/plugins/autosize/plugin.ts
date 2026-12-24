/**
 * vlist — Autosize Plugin
 *
 * Enables dynamic item measurement via ResizeObserver for items with
 * unknown sizes. Items are rendered without an explicit main-axis size,
 * measured once by ResizeObserver, then pinned to their measured size.
 *
 * Because a pinned item cannot grow, content that changes size after the
 * measurement (an image that loads or fails, a font swap, lazy content)
 * needs a fresh measurement. `load` and `error` events from descendants
 * trigger one automatically; `list.remeasure(index?)` does it on demand.
 *
 * Priority 5 — runs before grid/masonry (10) so the measured cache
 * is in place before layout plugins consume it.
 *
 * Requires: `item.estimatedHeight` or `item.estimatedWidth` in config
 */

import type { VListItem } from "../../types";
import type { VListPlugin, PluginContext } from "../../core/types";
import type { EngineState } from "../../core/state";
import { MAX_VIRTUAL_SIZE } from "../../constants";

// =============================================================================
// Config
// =============================================================================

export interface AutosizePluginConfig {
  gap?: number;
}

// =============================================================================
// Factory
// =============================================================================

/** Methods the autosize plugin adds to the list instance. */
export interface AutosizeMethods {
  /** Whether the item at `index` has been measured. */
  isMeasured(index: number): boolean;
  /** Drop the measurement for `index`, or for every item when omitted. */
  remeasure(index?: number): void;
  /** Record a measured size for `index`. */
  setMeasuredSize(index: number, size: number): void;
  /** How many items have been measured. */
  getMeasuredCount(): number;
}

export function autosize<T extends VListItem = VListItem>(
  config?: AutosizePluginConfig,
): VListPlugin<T, AutosizeMethods> {
  let gap = config?.gap ?? 0;

  let observer: ResizeObserver | null = null;
  // Lists this instance is installed on. A scroll-mode switch rebuilds the
  // list with the same plugin instances, so for a moment the instance is on
  // two lists; the old one's teardown must not take the new one's observer
  // and measurements with it (as masonry, carousel and table learned in
  // #292-#294). Measured on the social feed: after the switch every row that
  // scrolled into view was the 160 px estimate against 590 px of content.
  let installs = 0;
  let storedCtx: PluginContext<T> | null = null;
  let engineState: EngineState;
  let scroll: PluginContext<T>["scroll"];
  let isX: boolean;
  let sizeProp: "width" | "height";
  let estimatedSize: number;

  const measured = new Map<string | number, [number, unknown]>();
  // Measured items queued for a fresh measurement on the next commit.
  const pendingRemeasure = new Set<string | number>();
  const elementToIndex = new WeakMap<Element, number>();

  /**
   * Index-space translators (#363). The measurements here are keyed and read
   * back in the DATA space (a grouped size cache calls sizeFn with
   * entry.dataIndex), but a layout plugin keys its rendered-element map and
   * stamps `data-index` in the LAYOUT space — groups() counts the headers.
   * Resolve the hooks per call: a layout plugin (groups at priority 11) sets
   * up after this one (priority 5), so they are not registered yet at setup.
   * Without a layout plugin the spaces coincide and the lookups are identity.
   */
  const toLayoutIndex = (i: number): number =>
    (storedCtx?.hooks.get("_dataToLayoutIndex") as ((x: number) => number) | undefined)?.(i) ?? i;
  const toDataIndex = (i: number): number =>
    (storedCtx?.hooks.get("_layoutToDataIndex") as ((x: number) => number) | undefined)?.(i) ?? i;

  let pendingScrollDelta = 0;
  let pendingContentSizeUpdate = false;
  let pinnedToEnd = false;
  let animatingToEnd = false;
  // -1 unless a thumb drag reached the end. The offset it reached. The
  // native drag rewrites scroll while the button is down; the idle after
  // release snaps once and clears this. A drag back above it lets go.
  let dragAnchor = -1;
  let nativeThumb = false;
  // Last scroll maximum handed to the scroller. The cache runs ahead of it
  // while a drag is in progress.
  let publishedMax = 0;
  let tracks: HTMLCollectionOf<Element> | null = null;
  let dragClass = "";
  let horizClass = "";

  const END_THRESHOLD = 2;

  const getItemId = (index: number): string | number => storedCtx?.items.at(index)?.id ?? index;

  function sizeFn(index: number): number {
    return measured.get(getItemId(index))?.[0] ?? estimatedSize;
  }

  function isMeasured(index: number): boolean {
    const item = storedCtx?.items.at(index);
    if (!item) return false;
    const id = item.id ?? index;
    if (pendingRemeasure.has(id)) return false;
    const m = measured.get(id);
    if (!m) return false;
    return Boolean((item as Record<string, unknown>)._isPlaceholder) || m[1] === item;
  }

  /**
   * Drop the measurements of items the list no longer holds.
   *
   * `measured` is keyed by item id, so an item that leaves — a new page under
   * fresh ids, a filter, a removal, an insert that shifts the rest — would
   * leave its entry behind. The size function only ever looks up the ids the
   * list has now, so that entry can never be read again, while the cache grows
   * with every item ever measured and each entry holds its item, keeping the
   * departed object alive. `getMeasuredCount()` counts what is in the list.
   *
   * Liveness is the list's current ids, read through the same `items.at` the
   * size function uses: one pass per data change, nothing allocated per item.
   * An id the list still has keeps its entry even when the item object changed
   * (updateItem, a page re-delivered under the same ids) — the row keeps its
   * measured height instead of snapping back to the estimate, and `isMeasured`
   * still reports false for it, so it is measured again.
   *
   * A data() placeholder (`__placeholder_${index}`) needs no case of its own:
   * the load writes the store before it notifies, so by the time the rebuild
   * that announces it runs, the placeholder's id has already left the list.
   */
  function pruneMeasured(): void {
    const ctx = storedCtx;
    if (!ctx || engineState.destroyed || measured.size === 0) return;
    const total = engineState.totalItems;
    let live: Set<string | number> | null = null;
    for (let i = 0; i < total; i++) {
      const item = ctx.items.at(i);
      if (!item) continue;
      const id = item.id ?? i;
      if (!measured.has(id)) continue;
      if (live === null) live = new Set();
      live.add(id);
    }
    if (live === null) {
      // Nothing in the list is measured: every entry is departed work.
      measured.clear();
      pendingRemeasure.clear();
      return;
    }
    for (const id of measured.keys()) {
      if (live.has(id)) continue;
      measured.delete(id);
      // A queued re-measure of an item that left has nothing to re-measure.
      pendingRemeasure.delete(id);
    }
  }

  // The sweep has to be run by the engine, and the size cache's rebuild is the
  // one funnel every data change goes through: the core rebuilds it in
  // setItems, append, prepend, insert, remove and removeItems, the data plugin
  // when a page loads or a reload clears one, search when a filter is applied
  // or cleared. So the rebuild is wrapped here, the way groups and tree wrap
  // it.
  //
  // A later `setConfig` (groups at priority 11, table at 10 — both after this
  // plugin's 5) replaces the cache's methods wholesale and drops that wrapper:
  // measured on a groups() list, the wrapper installed in setup was no longer
  // on the cache once the layout plugin had finished. So `setConfig` is
  // wrapped too, and the sweep re-installed on whatever cache it leaves —
  // with the delegate read at that moment, never a stale one (the trap
  // `_setSizeCacheBase` exists for).
  //
  // `sweeping` keeps it to one sweep per rebuild should the chain ever hold
  // two copies of it: a layout plugin's hook calling through this one, and a
  // later swap re-installing above it.
  let sweepInstalled: ((total: number) => void) | null = null;
  let setConfigPatched: ((sc: number | ((index: number) => number), gap?: number) => void) | null = null;
  let sweeping = false;

  function installSweep(): void {
    const cache = storedCtx!.sizes.cache;
    const rebuild = cache.rebuild;
    const sweep = (total: number): void => {
      if (sweeping) {
        rebuild(total);
        return;
      }
      sweeping = true;
      try {
        pruneMeasured();
        rebuild(total);
      } finally {
        sweeping = false;
      }
    };
    sweepInstalled = sweep;
    cache.rebuild = sweep;
  }

  function keepSweepInstalled(): void {
    if (storedCtx!.sizes.cache.rebuild === sweepInstalled) return;
    installSweep();
  }

  function patchSetConfig(): void {
    const ctx = storedCtx!;
    const sizes = ctx.sizes;
    if (setConfigPatched !== null && sizes.setConfig === setConfigPatched) return;
    const base = sizes.setConfig;
    const patched = (config: number | ((index: number) => number), specGap?: number): void => {
      base(config, specGap);
      // The capability outlives the install that patched it (a destroyed list,
      // a scroll-mode switch, a second install): only the cache of the install
      // this patch belongs to is kept swept.
      if (storedCtx === ctx) keepSweepInstalled();
    };
    setConfigPatched = patched;
    sizes.setConfig = patched;
  }

  /**
   * Queue a fresh measurement. With an index, the item is re-observed on the
   * next commit and its new size replaces the old one, correcting the scroll
   * position by the real delta. Without an index, every measurement is
   * dropped and items are measured again as they render.
   *
   * @param index Zero-based item index; omit to invalidate all cached sizes.
   * Unknown or unmeasured indices are ignored. A single-item request keeps the
   * previous size for scroll correction until ResizeObserver supplies the new
   * measurement; a full reset immediately falls back to estimates, including
   * for offscreen items. Manual requests share the automatic load/error queue.
   */
  function remeasure(index?: number): void {
    if (!storedCtx || engineState.destroyed) return;
    if (index === undefined) {
      if (measured.size === 0) return;
      measured.clear();
      pendingRemeasure.clear();
      storedCtx.sizes.rebuild();
      updateContentSize();
    } else {
      const id = getItemId(index);
      if (!measured.has(id)) return;
      pendingRemeasure.add(id);
    }
    storedCtx.render.force();
  }

  // Maximum logical scroll position, derived from the size cache rather than
  // native scroll geometry. With a logical handler (RFC-012)
  // `viewport.scrollHeight` is the content element's own size, not the full
  // virtual size, so reading it would treat that edge as the list end. This matches the end-aligned scroll target
  // computed in `setScrollToIndexFn` below, and is mode-independent.
  function maxScrollPos(): number {
    return Math.max(
      0,
      storedCtx!.sizes.cache.getTotalSize() + storedCtx!.config.mainAxisPadding - engineState.containerSize,
    );
  }

  function isAtEnd(): boolean {
    const maxScroll = maxScrollPos();
    return maxScroll > 0 && scroll.getPixelEquivalent() >= maxScroll - END_THRESHOLD;
  }

  // A drag that reached the end but has not seen the growth yet sits on the
  // maximum published so far, short of the cache's new end.
  function atDragEnd(pos: number): boolean {
    return isAtEnd() || (publishedMax > 0 && pos >= publishedMax - END_THRESHOLD);
  }

  // The synthetic thumb sets its dragging class. The native thumb is a pointer
  // held on the scroller, outside the client area (the gutter). Page mode
  // scrolls the document, so that gutter is on the document element.
  function customThumbHeld(): boolean {
    const bars = tracks;
    if (!bars) return false;
    for (let i = 0; i < bars.length; i++) {
      const el = bars[i]!;
      if (el.classList.contains(horizClass) !== isX) continue;
      if (el.classList.contains(dragClass)) return true;
    }
    return false;
  }

  function thumbHeld(): boolean {
    return nativeThumb || customThumbHeld();
  }

  function snapToEnd(): void {
    const maxScroll = maxScrollPos();
    if (maxScroll > scroll.getPixelEquivalent()) {
      storedCtx!.scroll.to(maxScroll);
    }
  }

  function updateContentSize(): void {
    storedCtx!.render.contentSize(storedCtx!.sizes.cache.getTotalSize());
    publishedMax = maxScrollPos();
  }

  /**
   * Refresh the prefix sums over `low..high`, the indices a batch changed.
   *
   * A layout plugin (groups, grid) can replace the size cache with one keyed
   * by its own layout indices, where a data index names the wrong rows. Such a
   * plugin hooks `rebuild` to do the mapping, so that hook's presence is the
   * signal to fall back to the full rebuild — the only call that still lands
   * on the right entries.
   */
  function refreshSizes(low: number, high: number): void {
    const ctx = storedCtx!;
    if (ctx.hooks.get("_setSizeCacheBase")) ctx.sizes.rebuild();
    else ctx.sizes.cache.invalidate(low, high);
  }

  return {
    name: "autosize",
    priority: 5,

    setup(ctx: PluginContext<T>): void {
      installs++;
      scroll = ctx.scroll;
      storedCtx = ctx;
      engineState = ctx.getState();
      isX = ctx.config.axis.primary === "x";
      sizeProp = isX ? "width" : "height";
      // Paint containment is for a native scroller only. The synthetic handler
      // sizes the content at 100% during attach, which is done before this
      // turn ends. page() keeps a pixel height and never emits scroll:mode,
      // even when the option says synthetic, so the option alone is not the
      // source.
      const autosizeClass = `${ctx.config.classPrefix}--autosize`;
      const extentIsNative = (): boolean => ctx.dom.content.style[sizeProp].endsWith("px");
      const syncAutosizeClass = (): void => {
        ctx.dom.root.classList.toggle(autosizeClass, extentIsNative());
      };
      if (ctx.config.scrollMode === "synthetic") queueMicrotask(syncAutosizeClass);
      else ctx.dom.root.classList.add(autosizeClass);
      const offScrollMode = ctx.emitter.on("scroll:mode", syncAutosizeClass);
      ctx.hooks.onDestroy(() => {
        offScrollMode();
        ctx.dom.root.classList.remove(autosizeClass);
      });
      if (gap === 0) gap = ctx.config.gap;
      dragAnchor = -1;
      nativeThumb = false;
      publishedMax = maxScrollPos();
      const prefix = ctx.config.classPrefix;
      dragClass = prefix + "-scrollbar--dragging";
      horizClass = prefix + "-scrollbar--horizontal";
      const pageClass = prefix + "--page";
      tracks = ctx.dom.root.getElementsByClassName(prefix + "-scrollbar");

      // Read estimated size from the current sizeCache before replacing it.
      // The initial cache already has gap baked in — read the raw spec size.
      estimatedSize = typeof ctx.sizes.rawSpec === "function"
        ? (ctx.sizes.rawSpec as (i: number) => number)(0) + gap
        : (ctx.sizes.rawSpec as number) + gap;

      // Replace the fixed sizeCache with a variable one backed by measurements
      ctx.sizes.setConfig(sizeFn, gap);

      // A measurement must not outlive the item it measured (see pruneMeasured
      // and installSweep above).
      patchSetConfig();
      keepSweepInstalled();

      // ResizeObserver for measuring items
      const own = new ResizeObserver((entries) => {
        if (engineState.destroyed || !storedCtx) return;

        let hasNewMeasurements = false;
        // Lowest and highest index the batch changed. The size cache only
        // re-reads the blocks this range covers, so a handful of measured
        // rows no longer costs one Map lookup per item in the list.
        let changedLow = -1;
        let changedHigh = -1;
        const firstVisible = ctx.sizes.cache.indexAtOffset(scroll.getPixelEquivalent());

        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const index = elementToIndex.get(el);
          if (index === undefined) continue;

          // Verify element wasn't recycled to a different item. The stamp is
          // in the layout space (groups counts the headers), the key in the
          // data space — compare in the stamp's space (#363).
          if (el.getAttribute("data-index") !== String(toLayoutIndex(index))) {
            own.unobserve(el);
            continue;
          }

          const item = storedCtx.items.at(index);
          if (!item) {
            own.unobserve(el);
            continue;
          }
          const id = item.id ?? index;

          if (isMeasured(index)) continue;

          // borderBoxSize is missing on polyfills and on older WebKit, which
          // shipped ResizeObserver with contentRect only. contentRect is the
          // content box, so it undershoots a row that has padding or a border.
          const boxSize = entry.borderBoxSize?.[0];
          let newSize: number;
          if (boxSize) {
            newSize = isX ? boxSize.inlineSize : boxSize.blockSize;
          } else {
            const rect = el.getBoundingClientRect();
            newSize = isX ? rect.width : rect.height;
          }
          if (newSize <= 0) continue;

          const sizeWithGap = newSize + gap;
          // A remeasured item corrects by the delta from its previous
          // measurement, not from the estimate.
          const wasMeasured = measured.has(id);
          const oldSize = measured.get(id)?.[0] ?? estimatedSize;

          measured.set(id, [sizeWithGap, item]);
          pendingRemeasure.delete(id);
          if (!wasMeasured || sizeWithGap !== oldSize) {
            hasNewMeasurements = true;
            if (changedLow < 0 || index < changedLow) changedLow = index;
            if (index > changedHigh) changedHigh = index;
          }

          // firstVisible comes from the size cache, which a layout plugin
          // keys by layout index — compare positions in that same space.
          if (toLayoutIndex(index) < firstVisible && sizeWithGap !== oldSize) {
            pendingScrollDelta += sizeWithGap - oldSize;
          }

          own.unobserve(el);

          // Pin the element to its measured size
          el.style[sizeProp] = `${newSize}px`;
        }

        if (!hasNewMeasurements) return;

        const atEnd = isAtEnd();

        // Refresh the prefix sums over the measured range only
        refreshSizes(changedLow, changedHigh);

        const isScrolling = engineState.scrollDirection !== 0;
        const nearEnd = engineState.totalItems > 0
          && engineState.prevRangeEnd >= engineState.totalItems - 1;
        const shouldPin = pinnedToEnd && !animatingToEnd;
        const customThumb = customThumbHeld();
        // A native thumb drag maps each pointer step through the current
        // content height. Publishing a new height while that drag is in
        // progress grows the range under the pointer and the thumb lags it.
        // The shift still runs, so a row above the viewport does not move
        // the visible item; the height settles in onIdle. A smooth jump to
        // the end is the exception: the browser clamps its target to the
        // current height, and deferring the write leaves the jump short.
        // A custom thumb drag maps to the size cache, so publish immediately
        // so auto-mode native scrollTop is not clamped short of the grown range.
        const publishSize = shouldPin || atEnd || nearEnd || animatingToEnd || !isScrolling || customThumb;

        if (pendingScrollDelta) {
          // Held at the end on a custom thumb: a compensating shrink above
          // and grow inside leaves the total unchanged, and shifting would
          // walk the list off the end with nothing to put it back.
          if (!(customThumb && atEnd)) {
            // The corrected position may exceed the previous native limit.
            // Publish the whole height when this frame is allowed to. While a
            // scroll is in progress, publish only the pixels the shift needs,
            // so a native thumb does not take on the full measured range and
            // the anchor is not clamped back by the old height.
            if (publishSize) {
              updateContentSize();
            } else {
              const raw = storedCtx!.dom.content.style[sizeProp];
              // A percentage is the synthetic stage. parseFloat("100%") is 100,
              // and writing pixels there builds a native range. A native list,
              // including page(), publishes a px height.
              if (raw.endsWith("px")) {
                const published = parseFloat(raw);
                const needed = scroll.getPixelEquivalent() + pendingScrollDelta + engineState.containerSize;
                if (!(published >= needed)) {
                  storedCtx!.dom.content.style[sizeProp] = Math.min(needed, MAX_VIRTUAL_SIZE) + "px";
                }
              }
            }
            ctx.scroll.shiftBy(pendingScrollDelta);
          }
          pendingScrollDelta = 0;
        }

        if (publishSize) {
          updateContentSize();
          pendingContentSizeUpdate = false;

          if (shouldPin || (atEnd && !customThumb)) {
            snapToEnd();
          }
        } else {
          pendingContentSizeUpdate = true;
        }

        ctx.render.force();
      });
      observer = own;

      // End-pinning with dynamic scroll target: when scrollToIndex targets
      // the last item with "end" alignment, use a dynamic target function so
      // the smooth scroll tracks the real maxScroll as measurements change it.
      // After the animation, pinnedToEnd keeps snapping on subsequent
      // measurements until the user scrolls away.
      ctx.scroll.setToIndexFn((index: number, align: string, behavior?: string, duration?: number, easing?: (t: number) => number): void | false => {
        const isEndAligned = index >= engineState.totalItems - 1 && align === "end";
        pinnedToEnd = isEndAligned;
        animatingToEnd = false;

        if (!isEndAligned) return false;

        const mp = ctx.config.mainAxisPadding;
        const dynamicTarget = (): number => {
          const totalSize = ctx.sizes.cache.getTotalSize();
          return Math.max(0, totalSize + mp - engineState.containerSize);
        };

        if (behavior === "smooth") {
          animatingToEnd = true;
          ctx.scroll.smoothTo(dynamicTarget, duration ?? 300, easing, () => {
            animatingToEnd = false;
            // Measurements taken on the last frames defer their height write
            // until this moment. Publish it, then land on the end it describes.
            if (pendingContentSizeUpdate) {
              updateContentSize();
              pendingContentSizeUpdate = false;
            }
            snapToEnd();
          });
        } else {
          ctx.scroll.to(dynamicTarget());
        }
      });

      const unpinOnUserScroll = (): void => {
        pinnedToEnd = false;
        dragAnchor = -1;
      };
      const viewport = ctx.dom.viewport;
      viewport.addEventListener("wheel", unpinOnUserScroll, { passive: true });
      viewport.addEventListener("touchstart", unpinOnUserScroll, { passive: true });
      const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0) return;
        const target = event.target as Node | null;
        if (tracks && target) {
          for (let i = 0; i < tracks.length; i++) {
            if (tracks[i]!.contains(target)) { pinnedToEnd = false; return; }
          }
        }
        const el = ctx.dom.root.classList.contains(pageClass) ? document.documentElement : viewport;
        if (target !== el) return;
        const outside = isX ? event.offsetY >= el.clientHeight : event.offsetX >= el.clientWidth;
        if (!outside) return;
        pinnedToEnd = false;
        nativeThumb = true;
        dragAnchor = -1;
      };
      // Capture phase on the document: this runs before the scrollbar's own
      // handler drops its dragging class, so the drag is still visible. The
      // release decides the anchor: on the end, it arms; anywhere else, the
      // drag let go, whatever an earlier idle recorded.
      const onPointerUp = (): void => {
        if (thumbHeld()) {
          const pos = scroll.getPixelEquivalent();
          dragAnchor = atDragEnd(pos) ? pos : -1;
        }
        nativeThumb = false;
      };
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("pointerup", onPointerUp, true);
      document.addEventListener("pointercancel", onPointerUp, true);

      ctx.hooks.onDestroy((): void => {
        viewport.removeEventListener("wheel", unpinOnUserScroll);
        viewport.removeEventListener("touchstart", unpinOnUserScroll);
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("pointerup", onPointerUp, true);
        document.removeEventListener("pointercancel", onPointerUp, true);
      });

      // Late-sizing content: `load`/`error` from images, iframes and the like
      // do not bubble, but a capture listener on the content element sees
      // them. One listener pair per list, not per item. Unmeasured items are
      // still observed and need nothing here.
      const content = ctx.dom.content;
      const onMediaEvent = (event: Event): void => {
        const target = event.target as Element | null;
        if (!target || target === content) return;
        const item = target.closest("[data-index]");
        if (!item || item.parentNode !== content) return;
        // The stamp is in the layout space; a header translates to -1 and
        // owns no measurement (#363).
        const index = toDataIndex(Number(item.getAttribute("data-index")));
        if (index >= 0 && isMeasured(index)) remeasure(index);
      };
      content.addEventListener("load", onMediaEvent, true);
      content.addEventListener("error", onMediaEvent, true);

      ctx.hooks.onDestroy((): void => {
        content.removeEventListener("load", onMediaEvent, true);
        content.removeEventListener("error", onMediaEvent, true);
      });

      // Public methods
      ctx.hooks.method("isMeasured", isMeasured);
      ctx.hooks.method("remeasure", remeasure);

      ctx.hooks.method("setMeasuredSize", (index: number, size: number): void => {
        const id = getItemId(index);
        measured.set(id, [size, storedCtx?.items.at(index)]);
        pendingRemeasure.delete(id);
        refreshSizes(index, index);
      });

      ctx.hooks.method("getMeasuredCount", (): number => measured.size);

      // Cleanup: this install's observer only. If a newer install has
      // replaced it, the shared one is that install's and stays.
      ctx.hooks.onDestroy((): void => {
        own.disconnect();
        if (observer === own) observer = null;
      });
    },

    hooks: {
      onCommit(state: EngineState): void {
        if (!observer || !storedCtx) return;

        for (let i = 0; i < state.visibleCount; i++) {
          const idx = state.visibleIndices[i]!;
          if (isMeasured(idx)) continue;

          // state.visibleIndices carries DATA indices (groups fills it that
          // way, headers skipped); a layout plugin's rendered-element map is
          // keyed by LAYOUT index. Look the element up in its own space, or a
          // header's measurement lands under the first row of its group (#363).
          const el = storedCtx.dom.renderedElement(toLayoutIndex(idx));
          if (!el) continue;

          // Clear the explicit size set by phase2Commit so
          // ResizeObserver can measure the natural content size.
          el.style[sizeProp] = "";
          elementToIndex.set(el, idx);
          observer.observe(el);
        }
      },

      onIdle(): void {
        if (!storedCtx) return;
        // The anchor is the published maximum a thumb drag reached. The
        // native drag keeps writing that offset while the button is down,
        // so the snap lands on the idle after release, once. A drag back
        // above the anchor lets go. Nothing arms the anchor except the drag.
        const pos = scroll.getPixelEquivalent();
        const atEnd = isAtEnd();
        const down = thumbHeld();
        if (down && (dragAnchor < 0 ? atDragEnd(pos) : atEnd)) dragAnchor = pos;
        if (pendingContentSizeUpdate) {
          updateContentSize();
          pendingContentSizeUpdate = false;
        }
        if (dragAnchor < 0) return;
        // Moved back from the anchor, held or not: the drag left the end.
        if (pos + END_THRESHOLD < dragAnchor) {
          dragAnchor = -1;
          return;
        }
        if (!down) dragAnchor = -1;
        snapToEnd();
      },
    },

    destroy(): void {
      installs = Math.max(0, installs - 1);
      // The measurements and the context belong to the newest install now.
      if (installs > 0) return;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      measured.clear();
      pendingRemeasure.clear();
      pinnedToEnd = false;
      animatingToEnd = false;
      storedCtx = null;
    },
  };
}
