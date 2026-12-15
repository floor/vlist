/**
 * vlist — Selection Plugin
 *
 * Manages selection state, click/keyboard handlers, ARIA attributes.
 * Adapted from v1 withSelection feature + a11y.ts to the v2 plugin interface.
 */

import type { VListItem, SelectionMode } from "../../types";
import type { VListPlugin, PluginContext } from "../../core/types";
import type { SizeCache } from "../../core/sizes";
import type { EngineState } from "../../core/state";
import {
  createSelectionState,
  moveFocus,
  getSelectedArray,
  claimPlaceholderSelection,
  type SelectionState,
} from "./state";
import { PLACEHOLDER_ID_PREFIX } from "../../constants";
import { retainFocus, syncActiveDescendant } from "../a11y/focus";
import { clampPageTarget } from "../../utils/grid-nav";

// =============================================================================
// Config
// =============================================================================

export interface SelectionPluginConfig<T extends VListItem = VListItem> {
  mode?: SelectionMode;
  initial?: Array<string | number>;
  followFocus?: boolean;
  focusOnClick?: boolean;
  /**
   * Return true to keep this item out of selection and off the active option.
   * `index` is the data index. Called when a click, key, or method tries to
   * select or move onto the item, not while the list scrolls. This plugin
   * does not set `aria-disabled`; paint that on the row in the item template.
   * When every item returns true, nothing is selected and no option is active.
   */
  isDisabled?: (item: T, index: number) => boolean;
  /**
   * Whether this plugin handles arrow/Home/End/PageUp-Down/Enter/Space
   * keyboard navigation. Default true. Set false to keep click-selection and
   * the selection model while letting an outer system own keyboard navigation
   * (e.g. a global, focus-independent hotkey layer).
   */
  keyboard?: boolean;
}

// =============================================================================
// Factory
// =============================================================================

const focusPreventScroll = { preventScroll: true };

/** Methods the selection plugin adds to the list instance. */
export interface SelectionMethods<T extends VListItem = VListItem> {
  /** Select one or more items by id. Does not move the viewport. */
  select(...ids: Array<string | number>): void;
  /** Deselect one or more items by id. */
  deselect(...ids: Array<string | number>): void;
  /** Toggle one item by id. */
  toggleSelect(id: string | number): void;
  /** Select every item (multiple mode only). */
  selectAll(): void;
  /** Clear the selection. */
  clearSelection(): void;
  /** Ids of the selected items. */
  getSelected(): Array<string | number>;
  /** The selected items. */
  getSelectedItems(): T[];
  /** Select the next item and scroll it into view. `select(id)` selects without moving the viewport. */
  selectNext(): void;
  /** Select the previous item and scroll it into view. `select(id)` selects without moving the viewport. */
  selectPrevious(): void;
}

export function selection<T extends VListItem = VListItem>(
  config?: SelectionPluginConfig<T>,
): VListPlugin<T, SelectionMethods<T>> {
  const mode: SelectionMode = config?.mode ?? "single";
  const followFocus = config?.followFocus ?? false;
  const focusOnClick = config?.focusOnClick ?? false;
  const keyboard = config?.keyboard ?? true;
  const isDisabled = config?.isDisabled;

  let state: SelectionState;
  let getItems: () => readonly T[];
  let forceRender: () => void;
  let emitter: PluginContext<T>["emitter"];
  let dom: PluginContext<T>["dom"];
  let sizeCache: SizeCache;
  let engineState: EngineState;
  let scrollTo: (pos: number) => void;
  let lastSelectedIndex = -1;
  // The pair that lets focus survive a layout change. state.focusedIndex is
  // LAYOUT space — the ring compares it to the render index — and a layout
  // index only means an item for the layout it was read in: a setItems that
  // inserts or removes a group moves the headers, and the same index then
  // paints the item's neighbour. Remember the data index the layout index
  // stood for when focus last moved, so the render state pass can put the
  // ring back on the item the user is on.
  let focusLayoutIdx = -1;
  let focusDataIdx = -1;

  const selectedItemCache = new Map<string | number, T>();

  let l2dFn: ((i: number) => number) | null = null;
  let d2lFn: ((i: number) => number) | null = null;
  let isGHFn: ((i: number) => boolean) | null = null;
  let sivFn: ((i: number) => void) | null = null;
  let getTotalFn: () => number;
  // getTotalFn is a layout-space bound: it walks focus across entries, so with
  // groups it counts headers too. Questions of the form "how many items are
  // there" need the data total instead — the engine's count is render-space,
  // and carousel inflates it to three laps. Plugins that know better publish
  // _getTotal; with none, the two spaces coincide.
  let getDataTotalFn: () => number;
  let resolved = false;
  let onCommitFn: (() => void) | null = null;

  function resolveOnce(ctx: PluginContext<T>): void {
    if (resolved) return;
    resolved = true;
    l2dFn = (ctx.hooks.get("_layoutToDataIndex") as typeof l2dFn) ?? null;
    d2lFn = (ctx.hooks.get("_dataToLayoutIndex") as typeof d2lFn) ?? null;
    isGHFn = (ctx.hooks.get("_isGroupHeader") as typeof isGHFn) ?? null;
    sivFn = (ctx.hooks.get("_scrollItemIntoView") as typeof sivFn) ?? null;
    loadedItemFn = (ctx.hooks.get("_getLoadedItem") as typeof loadedItemFn) ?? null;
    indexByIdFn = (ctx.hooks.get("_getIndexById") as typeof indexByIdFn) ?? null;
    const dataTotal = ctx.hooks.get("_getTotal") as (() => number) | undefined;
    if (dataTotal) getDataTotalFn = dataTotal;
    const gl = ctx.hooks.get("getGroupLayout") as (() => { totalEntries: number }) | undefined;
    if (gl) {
      const layout = gl();
      getTotalFn = () => layout.totalEntries;
    }
  }

  const toDataIndex = (layoutIdx: number): number =>
    l2dFn ? l2dFn(layoutIdx) : layoutIdx;

  let loadedItemFn: ((i: number) => T | undefined) | null = null;
  let indexByIdFn: ((id: string | number) => number) | null = null;
  const getItemByDataIndex = (dataIndex: number): T | undefined => {
    if (loadedItemFn) return loadedItemFn(dataIndex);
    return getItems()[dataIndex];
  };

  const getDataItemAtLayout = (layoutIdx: number): T | undefined => {
    const di = toDataIndex(layoutIdx);
    return di >= 0 ? getItemByDataIndex(di) : undefined;
  };

  // Data index. A header has none, and an item that has not loaded yet cannot
  // be asked, so both stay eligible for the placeholder path.
  const disabledAtLayout = (layoutIdx: number): boolean => {
    if (!isDisabled) return false;
    const di = toDataIndex(layoutIdx);
    const item = di >= 0 ? getItemByDataIndex(di) : undefined;
    return !!item && isDisabled(item, di);
  };

  const disabledId = (id: string | number): boolean => {
    if (!isDisabled) return false;
    // data() leaves ctx.items.all() empty. The id index is the one that store
    // publishes; an id it has not loaded yet is not refused.
    if (indexByIdFn) {
      const i = indexByIdFn(id);
      if (i >= 0) {
        const item = getItemByDataIndex(i);
        return !!item && isDisabled(item, i);
      }
    }
    const items = getItems();
    for (let i = 0; i < items.length; i++) if (items[i]?.id === id) return isDisabled(items[i]!, i);
    return false;
  };

  /**
   * Select, or toggle, whatever a layout index stands for. A row whose item
   * has not loaded yet stands for its data-space placeholder id — the same id
   * `doSelectRange` records — so a click or key on it is kept and claimed when
   * the chunk arrives, instead of being dropped. No-op when the index names no
   * item at all: past the data total, or with no async store.
   */
  const atLayout = (layoutIdx: number, toggle: boolean): void => {
    const di = toDataIndex(layoutIdx);
    const item = di >= 0 ? getItemByDataIndex(di) : undefined;
    if (item) {
      toggle ? doToggle(item.id, item) : doSelect(item.id, item);
      return;
    }
    if (!loadedItemFn) return;
    if (di < 0 || di >= getDataTotalFn()) return;
    const ph = PLACEHOLDER_ID_PREFIX + di;
    if (toggle && state.selected.has(ph)) doDeselect(ph);
    else doSelect(ph);
  };

  /**
   * Keep state.focusedIndex and the data index it stands for in step.
   *
   * Runs in the render state pass, once per visible row per commit — the pass
   * that visits every rendered row, so a remap lands before the focused row's
   * is.focused is derived and the ring is painted from it. No new hook, no
   * timer. With groups() the translation is a binary search over the group
   * boundaries, so a commit with a grouped layout costs one search per visible
   * row; the common frame allocates nothing. A layout that changed under a
   * still focus is the only branch that writes: it maps the remembered data
   * index back to the index that now paints it and returns that index, so the
   * caller can re-point the announced row; every other branch returns -1.
   */
  const syncFocusPair = (): number => {
    const fi = state.focusedIndex;
    if (fi !== focusLayoutIdx) {
      // Focus moved since the last pass: the layout index is authoritative.
      focusLayoutIdx = fi;
      focusDataIdx = fi >= 0 ? toDataIndex(fi) : -1;
      return -1;
    }
    if (fi < 0) return -1;
    const di = toDataIndex(fi);
    if (di === focusDataIdx) return -1;
    // The item moved: the layout was rebuilt under the focus.
    const want = d2lFn ? d2lFn(focusDataIdx) : focusDataIdx;
    if (want >= 0 && want < getTotalFn()) {
      state.focusedIndex = want;
      focusLayoutIdx = want;
      return want;
    }
    // The item is not in the new layout. Re-anchor on what this index paints
    // now, so the pass does not remap (or re-derive) on every frame.
    focusDataIdx = di;
    return -1;
  };

  const skipHeaders = (from: number, step: number, total: number): number => {
    if (!isGHFn && !isDisabled) return from;
    // A grid row is `nav.ud` items, not one. Walking by 1 leaves the column.
    const d = step || 1;
    let i = from;
    while (i >= 0 && i < total) {
      if (!isGHFn?.(i) && !disabledAtLayout(i)) return i;
      i += d;
    }
    i = from - d;
    while (i >= 0 && i < total) {
      if (!isGHFn?.(i) && !disabledAtLayout(i)) return i;
      i -= d;
    }
    return isDisabled ? -1 : from;
  };

  // ── Selection mutations (keep Set + item cache in sync) ────────

  function doSelect(id: string | number, item?: T): void {
    if (disabledId(id)) return;
    if (mode === "single") doClear();
    state.selected.add(id);
    if (item) selectedItemCache.set(id, item);
  }

  function doToggle(id: string | number, item?: T): void {
    if (state.selected.has(id)) doDeselect(id);
    else doSelect(id, item);
  }

  function doClear(): void {
    state.selected.clear();
    selectedItemCache.clear();
  }

  function doDeselect(id: string | number): void {
    state.selected.delete(id);
    selectedItemCache.delete(id);
  }

  function doSelectRange(fromLayout: number, toLayout: number): void {
    const start = Math.min(fromLayout, toLayout);
    const end = Math.max(fromLayout, toLayout);
    for (let i = start; i <= end; i++) {
      if (isGHFn?.(i)) continue;
      const item = getDataItemAtLayout(i);
      if (item) {
        if (disabledAtLayout(i)) continue;
        state.selected.add(item.id);
        selectedItemCache.set(item.id, item);
      } else if (loadedItemFn) {
        const di = toDataIndex(i);
        if (di >= 0) state.selected.add(PLACEHOLDER_ID_PREFIX + di);
      }
    }
  }

  function doSelectAll(): void {
    // Layout space: this walks entries and skips headers, so it needs the
    // layout count. The engine's total is not it under groups — with ten items
    // in two groups this looped to ten and stopped two entries short, quietly
    // selecting eight.
    //
    // With no layout translator the two spaces coincide, and there the engine
    // total lags an async adapter: before the first chunk commits it is still
    // 0 while the adapter has already declared its total, so select-all
    // selected nothing. The data total is the published answer; with no async
    // store it defaults to the engine total, so that branch costs nothing
    // where nothing changed.
    const total = l2dFn ? getTotalFn() : getDataTotalFn();
    if (total > 0) doSelectRange(0, total - 1);
  }

  function collectSelectedItems(): T[] {
    if (state.selected.size === 0) return [];

    if (selectedItemCache.size >= state.selected.size) {
      const result: T[] = [];
      for (const id of state.selected) {
        const item = selectedItemCache.get(id);
        if (item) result.push(item);
      }
      if (result.length === state.selected.size) return result;
    }

    const result: T[] = [];
    const remaining = new Set(state.selected);
    // Layout space, as in doSelectAll.
    const total = getTotalFn();
    for (let i = 0; i < total && remaining.size > 0; i++) {
      if (isGHFn?.(i)) continue;
      const item = getDataItemAtLayout(i);
      if (item && remaining.has(item.id)) {
        result.push(item);
        selectedItemCache.set(item.id, item);
        remaining.delete(item.id);
      }
    }
    return result;
  }

  function emitSelectionChange(): void {
    forceRender();
    emitter.emit("selection:change", {
      selected: getSelectedArray(state.selected),
      items: collectSelectedItems(),
    });
  }

  let hitIndex = -1;

  return {
    name: "selection",
    priority: 50,

    hooks: {
      onCommit(): void {
        onCommitFn?.();
      },
    },

    setup(ctx: PluginContext<T>): void {
      getItems = ctx.items.all.bind(ctx);
      const initial = config?.initial;
      state = createSelectionState(initial);
      forceRender = ctx.render.force.bind(ctx);
      emitter = ctx.emitter;
      dom = ctx.dom;
      const resolvedConfig = ctx.config;
      sizeCache = ctx.sizes.cache;
      engineState = ctx.getState();
      scrollTo = ctx.scroll.to.bind(ctx);
      getTotalFn = () => engineState.totalItems;
      getDataTotalFn = () => engineState.totalItems;
      if (initial && isDisabled) {
        // data() has already registered its id lookup (priority 20). Items
        // that are not loaded yet stay; load:end drops them once they resolve.
        resolveOnce(ctx);
        for (let n = 0; n < initial.length; n++) if (disabledId(initial[n]!)) state.selected.delete(initial[n]!);
      }

      if (mode === "none") {
        const noop = (): void => {};
        const empty = (): never[] => [];
        for (const m of ["select", "deselect", "toggleSelect", "selectAll", "clearSelection", "selectNext", "selectPrevious", "_seedSelection", "_getFocusedId", "_focusById"]) {
          ctx.hooks.method(m, noop);
        }
        ctx.hooks.method("getSelected", empty);
        ctx.hooks.method("getSelectedItems", empty);
        return;
      }

      // Past the "none" early return: a list with no selection semantics is not
      // a listbox. Claiming the role there put the list in the tab order and
      // announced every item as an option, with no keyboard handler behind it.
      ctx.dom.enableListbox();

      const classPrefix = resolvedConfig.classPrefix;
      const itemIdPrefix = `${resolvedConfig.idPrefix}-item-`;

      ctx.render.setStateFn((index: number, is: { selected: boolean; focused: boolean }): void => {
        resolveOnce(ctx);
        if (state.selected.size > 0) {
          const di = toDataIndex(index);
          const item = di >= 0 ? getDataItemAtLayout(index) : undefined;
          const id = item?.id;
          if (id !== undefined) {
            if (state.selected.has(id)) {
              is.selected = true;
            } else if (
              isDisabled &&
              state.selected.has(PLACEHOLDER_ID_PREFIX + di) &&
              isDisabled(item as T, di)
            ) {
              // A range recorded this row before it loaded. Now that the item
              // is known to be disabled, drop the placeholder instead of
              // claiming it. The has() check keeps this off the scroll path.
              state.selected.delete(PLACEHOLDER_ID_PREFIX + di);
              selectedItemCache.delete(PLACEHOLDER_ID_PREFIX + di);
              is.selected = false;
            } else if (claimPlaceholderSelection(state.selected, di, id)) {
              is.selected = true;
              selectedItemCache.delete(PLACEHOLDER_ID_PREFIX + di);
              selectedItemCache.set(id, item as T);
            } else {
              is.selected = false;
            }
          } else {
            is.selected = loadedItemFn !== null && di >= 0 && state.selected.has(PLACEHOLDER_ID_PREFIX + di);
          }
        } else {
          is.selected = false;
        }
        // A layout change is only visible from inside the pass that walks the
        // rows: remap before the ring is derived from the index. When the pass
        // moves the focused row, re-point the announced descendant with the
        // same writer the focus moves use: the attribute otherwise keeps the
        // id of the index the item has just left, which now paints the item
        // beside it.
        const remapped = syncFocusPair();
        if (remapped >= 0 && state.focusVisible) setActiveDescendant(remapped);
        is.focused = state.focusVisible && state.focusedIndex === index;
      });

      ctx.hooks.method("_getSelectedIds", (): Set<string | number> => state.selected);
      ctx.hooks.method("_getFocusedIndex", (): number => state.focusVisible ? state.focusedIndex : -1);
      // table() replaces the render pipeline and never calls the state
      // function above, so the per-row remap cannot run there. A renderer
      // that paints focus itself calls this once per frame, before it reads
      // _getFocusedIndex: a layout that re-groups under a still focus is
      // settled here, and the attribute is re-pointed, so the frame it paints
      // rings and names the item the focus is on.
      ctx.hooks.method("_syncFocusState", (): void => {
        if (!state.focusVisible) return;
        resolveOnce(ctx);
        const remapped = syncFocusPair();
        if (remapped >= 0) setActiveDescendant(remapped);
      });

      dom.root.classList.add(`${classPrefix}--selectable`);

      // ── Helpers ────────────────────────────────────────────────

      const findItemFromEvent = (event: MouseEvent): boolean => {
        hitIndex = -1;
        const el = (event.target as HTMLElement).closest("[data-index]") as HTMLElement | null;
        if (!el) return false;
        const layoutIdx = parseInt(el.dataset.index ?? "-1", 10);
        if (layoutIdx < 0) return false;
        if (isGHFn?.(layoutIdx)) return false;
        hitIndex = layoutIdx;
        return true;
      };

      let selGridGap = 0;
      const scrollFocusIntoView = (index: number): void => {
        if (index < 0) return;
        // writeScroll() commits the position; it does not stop an animation
        // already in flight. Cancel through the scroll owner even when this
        // item is already visible — otherwise the scheduled frames keep
        // running and carry the selection off-screen.
        ctx.scroll.cancel();
        if (sivFn) { sivFn(index); return; }
        if (!selGridGap) {
          const gapFn = ctx.hooks.get("_getRowGap") as (() => number) | undefined;
          selGridGap = gapFn ? gapFn() : 0;
        }
        const nav = ctx.nav.get();
        const ci = nav.scrollIndex ? nav.scrollIndex(index) : index;
        const offset = sizeCache.getOffset(ci);
        const size = sizeCache.getSize(ci) - selGridGap;
        const cs = engineState.containerSize;
        const sp = ctx.scroll.getPixelEquivalent();
        const sp0 = resolvedConfig.startPadding;
        const sp1 = resolvedConfig.endPadding;

        // An item whose size plus both paddings exceeds the viewport fits
        // neither alignment: a top write leaves its bottom below the viewport,
        // so the next focus-in takes the bottom branch; a bottom write leaves
        // its top above, so the one after takes the top branch — the two flip
        // on every focus cycle (#31). Pin such an item to its start, where
        // native scrollIntoView({ block: "start" }) settles for a target that
        // does not fit.
        if (offset < sp || size + sp0 + sp1 > cs) {
          scrollTo(offset);
        } else if (sp0 + offset + size + sp1 > sp + cs) {
          scrollTo(sp0 + offset + size + sp1 - cs);
        }
      };

      // ── Focus In/Out ──────────────────────────────────────────

      let activeId = "";
      let activeAttached = false;

      const setActiveDescendant = (index: number): void => {
        const all = dom.content.querySelectorAll(`[data-index="${index}"]`);
        let el: HTMLElement | null = null;
        for (let i = 0; i < all.length; i++) {
          const candidate = all[i] as HTMLElement;
          if (candidate.style.display !== "none") { el = candidate; break; }
        }
        if (!el && all.length > 0) el = all[0] as HTMLElement;
        // A regroup paints the focused row after this lookup. An empty id is
        // the header still sitting at the new index, not the committed item.
        activeId = el?.id || itemIdPrefix + index;
        dom.content.setAttribute("aria-activedescendant", activeId);
        activeAttached = true;
      };

      const clearActiveDescendant = (): void => {
        activeId = "";
        activeAttached = false;
        dom.content.removeAttribute("aria-activedescendant");
      };

      onCommitFn = (): void => {
        if (activeId) activeAttached = syncActiveDescendant(dom, activeId, activeAttached);
      };

      const restoringFocus = retainFocus(ctx, (): void => {
        if (engineState.destroyed) return;
        state.focusVisible = false;
        forceRender();
        clearActiveDescendant();
      });
      const onFocusIn = (): void => {
        if (engineState.destroyed || restoringFocus()) return;
        resolveOnce(ctx);
        if (!dom.content.matches(":focus-visible") && !dom.root.matches(":focus-visible")) return;
        const t = getTotalFn();
        if (t === 0) return;
        let tgt = state.focusedIndex >= 0 ? Math.min(state.focusedIndex, t - 1) : 0;
        tgt = skipHeaders(tgt, 1, t);
        if (tgt < 0) return;
        state.focusedIndex = tgt;
        state.focusVisible = true;
        setActiveDescendant(tgt);
        scrollFocusIntoView(tgt);
        forceRender();
      };
      dom.root.addEventListener("focusin", onFocusIn);

      ctx.hooks.onDestroy(() => {
        dom.root.removeEventListener("focusin", onFocusIn);
      });

      // ── Click handler ─────────────────────────────────────────

      ctx.hooks.onClick((event: MouseEvent): void => {
        resolveOnce(ctx);
        if (!findItemFromEvent(event)) return;
        if (disabledAtLayout(hitIndex)) return;

        if (mode === "multiple" && event.shiftKey && state.focusedIndex >= 0) {
          const anchor = lastSelectedIndex >= 0 ? lastSelectedIndex : state.focusedIndex;
          const anchorData = toDataIndex(anchor);
          const hitData = toDataIndex(hitIndex);
          if (anchorData >= 0 && hitData >= 0) {
            doSelectRange(anchor, hitIndex);
          }
          state.focusedIndex = hitIndex;
          state.focusVisible = focusOnClick;
          lastSelectedIndex = hitIndex;
          emitSelectionChange();
          return;
        }

        state.focusedIndex = hitIndex;
        state.focusVisible = focusOnClick;
        lastSelectedIndex = hitIndex;
        const focusTarget = dom.content.getAttribute("tabindex") !== null ? dom.content : dom.root;
        focusTarget.focus(focusPreventScroll);
        atLayout(hitIndex, mode !== "single");
        emitSelectionChange();
      });

      // ── Keyboard handler ──────────────────────────────────────
      // Skipped when keyboard:false — click-selection and the selection
      // model stay active, but arrow/Home/End/PageUp-Down/Enter/Space
      // navigation is left to an outer system (e.g. a global hotkey layer).

      if (keyboard) ctx.hooks.onKeydown((event: KeyboardEvent): void => {
          resolveOnce(ctx);
          const total = getTotalFn();
          if (total === 0) return;

          const nav = ctx.nav.get();
          const prevFocus = state.focusedIndex;
          let handled = false;
          let selectionChanged = false;
          // Non-zero only for a key that moved focus. Skip runs for those
          // keys alone: Tab, Enter, and Ctrl+A must not ask the predicate.
          let skipStep = 0;
          let skippedNav = false;

          if (nav.navigate && (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "PageUp" || event.key === "PageDown" || event.key === "Home" || event.key === "End")) {
            const navTotal = nav.total ? nav.total() : total;
            const next = nav.navigate(state.focusedIndex, event.key, navTotal);
            if (next !== state.focusedIndex) {
              state.focusedIndex = Math.max(0, Math.min(next, navTotal - 1));
            }
            state.focusVisible = true;
            handled = true;
            if (isDisabled) {
              skippedNav = true;
              // Ask the layout again, one lane step at a time. Page keys
              // continue by a single arrow so a disabled landing does not
              // jump another page. Home/End that cannot move fall through
              // to a linear walk.
              const stepKey = event.key === "PageDown" ? "ArrowDown" : event.key === "PageUp" ? "ArrowUp" : event.key;
              let guard = navTotal;
              while (guard-- > 0 && disabledAtLayout(state.focusedIndex)) {
                const nxt = nav.navigate(state.focusedIndex, stepKey, navTotal);
                const clamped = nxt < 0 ? 0 : nxt >= navTotal ? navTotal - 1 : nxt;
                if (clamped === state.focusedIndex) {
                  const back = stepKey === "ArrowUp" || stepKey === "ArrowLeft" || stepKey === "Home" ? -1 : 1;
                  state.focusedIndex = skipHeaders(state.focusedIndex, back, navTotal);
                  break;
                }
                state.focusedIndex = clamped;
              }
              if (state.focusedIndex < 0 || disabledAtLayout(state.focusedIndex)) {
                state.focusedIndex = -1;
                state.focusVisible = false;
              }
            }
          } else switch (event.key) {
            case "ArrowUp":
            case "ArrowDown":
            case "ArrowLeft":
            case "ArrowRight": {
              const isVert = event.key === "ArrowUp" || event.key === "ArrowDown";
              const isX = resolvedConfig.axis.primary === "x";
              const step = isVert === isX ? nav.lr : (nav.ud || 1);
              if (!step) break;
              const sign = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
              moveFocus(state, sign * step, total, resolvedConfig.reverse);
              state.focusVisible = true;
              handled = true;
              skipStep = sign * step;
              break;
            }

            case "Home":
              if (total > 0) state.focusedIndex = 0;
              state.focusVisible = true;
              handled = true;
              skipStep = 1;
              break;

            case "End":
              if (total > 0) state.focusedIndex = total - 1;
              state.focusVisible = true;
              handled = true;
              skipStep = -1;
              break;

            case "PageUp":
            case "PageDown": {
              const ud = nav.ud || 1;
              const idx = Math.max(0, state.focusedIndex);
              const si = nav.scrollIndex ? nav.scrollIndex(idx) : idx;
              const rowH = sizeCache.getSize(si);
              const cs = engineState.containerSize;
              const visRows = rowH > 0 ? Math.max(1, Math.floor(cs / rowH)) : 10;
              const pageSize = visRows * ud;

              if (l2dFn && d2lFn) {
                const curData = l2dFn(state.focusedIndex);
                const step = event.key === "PageUp" ? -pageSize : pageSize;
                const maxData = getDataTotalFn() - 1;
                // Column-preserving clamp so PageUp/Down at the top/bottom row
                // stays in the same column rather than jumping to the corner
                // (Home/End). #60
                state.focusedIndex = d2lFn(
                  clampPageTarget(curData + step, curData, ud, maxData + 1),
                );
              } else {
                const target =
                  event.key === "PageUp"
                    ? state.focusedIndex - pageSize
                    : state.focusedIndex + pageSize;
                state.focusedIndex = clampPageTarget(target, state.focusedIndex, ud, total);
              }
              state.focusVisible = true;
              handled = true;
              // Continue in the same column. The page already landed; a
              // disabled cell steps one row, not one item and not another page.
              skipStep = (event.key === "PageUp" ? -1 : 1) * ud;
              break;
            }

            case " ":
            case "Enter":
              if (event.key === " " && event.shiftKey && mode === "multiple" && state.focusedIndex >= 0) {
                if (lastSelectedIndex >= 0) {
                  const fromData = toDataIndex(lastSelectedIndex);
                  const toData = toDataIndex(state.focusedIndex);
                  if (fromData >= 0 && toData >= 0) {
                    doSelectRange(lastSelectedIndex, state.focusedIndex);
                  }
                }
                state.focusVisible = true;
                selectionChanged = true;
                handled = true;
                break;
              }
              if (state.focusedIndex >= 0) {
                atLayout(state.focusedIndex, true);
                lastSelectedIndex = state.focusedIndex;
                state.focusVisible = true;
                selectionChanged = true;
                handled = true;
              }
              break;

            case "a":
              if ((event.ctrlKey || event.metaKey) && mode === "multiple") {
                if (isDisabled) {
                  // Disabled rows are never selected, so size cannot equal the
                  // data total. A press that adds nothing clears instead.
                  const before = state.selected.size;
                  doSelectAll();
                  if (state.selected.size === before) doClear();
                } else if (state.selected.size === getDataTotalFn()) {
                  doClear();
                } else {
                  doSelectAll();
                }
                state.focusVisible = true;
                selectionChanged = true;
                handled = true;
              }
              break;

            case "Delete":
            case "Backspace":
              // Hidden type-to-search is editing text. Backspace belongs to
              // that query while it has characters; Delete still removes the
              // selection. Read at key time: search() registers `_k` after setup.
              if (event.key === "Backspace" && (ctx.hooks.get("_k") as (() => boolean) | undefined)?.()) break;
              if (state.selected.size > 0) {
                emitter.emit("delete", {
                  selected: getSelectedArray(state.selected),
                  items: collectSelectedItems(),
                });
                handled = true;
              }
              break;
          }

          // Skip group headers before shift-selection uses focusedIndex.
          // A disabled row is skipped the same way, and only after a key that
          // moved focus. -1 means none is enabled. Groups stay a step of one:
          // a header is an entry, not a grid column.
          if (skipStep !== 0 && isDisabled) {
            state.focusedIndex = skipHeaders(state.focusedIndex, isGHFn ? (skipStep < 0 ? -1 : 1) : skipStep, total);
            if (state.focusedIndex < 0) state.focusVisible = false;
          } else if (!skippedNav && state.focusedIndex !== prevFocus && isGHFn) {
            state.focusedIndex = skipHeaders(state.focusedIndex, state.focusedIndex >= prevFocus ? 1 : -1, total);
          }

          const focusMoved = state.focusedIndex !== prevFocus;

          // Shift+movement: extend selection
          if (event.shiftKey && mode === "multiple" && !selectionChanged && focusMoved) {
            const isArrow = event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight";
            if (isArrow && state.focusedIndex >= 0) {
              atLayout(state.focusedIndex, true);
              lastSelectedIndex = state.focusedIndex;
              selectionChanged = true;
            }

            const isCtrlHomeEnd = (event.ctrlKey || event.metaKey)
              && (event.key === "Home" || event.key === "End");
            if (isCtrlHomeEnd) {
              const fromLayout = prevFocus >= 0 ? prevFocus : state.focusedIndex;
              const fromData = toDataIndex(fromLayout);
              const toData = toDataIndex(state.focusedIndex);
              if (fromData >= 0 && toData >= 0) {
                doSelectRange(fromLayout, state.focusedIndex);
              }
              lastSelectedIndex = state.focusedIndex;
              selectionChanged = true;
            }
          }

          // Follow focus: auto-select on movement
          if (followFocus && mode === "single" && !selectionChanged && focusMoved && state.focusedIndex >= 0) {
            atLayout(state.focusedIndex, false);
            selectionChanged = true;
          }

          if (handled) {
            event.preventDefault();

            if (focusMoved && state.focusedIndex >= 0) {
              if (sivFn || !nav.navigate) scrollFocusIntoView(state.focusedIndex);
              setActiveDescendant(state.focusedIndex);
            } else if (focusMoved) {
              clearActiveDescendant();
            }

            if (selectionChanged) {
              emitSelectionChange();
            } else if (focusMoved) {
              forceRender();
              if (state.focusedIndex >= 0) {
                const item = getDataItemAtLayout(state.focusedIndex);
                if (item) {
                  // `index` is the data index (types.ts, focus:change): the
                  // DOM and the ring stay in layout space, but an app reading
                  // items[event.index] must land on the item the event names.
                  // a11y() emits data space for the same event.
                  emitter.emit("focus:change", { id: item.id, index: toDataIndex(state.focusedIndex) });
                }
              }
            }
          }
      });

      // ── Public methods ────────────────────────────────────────

      ctx.hooks.method("select", (...ids: Array<string | number>): void => {
        resolveOnce(ctx);
        for (const id of ids) doSelect(id);
        emitSelectionChange();
      });

      ctx.hooks.method("deselect", (...ids: Array<string | number>): void => {
        for (const id of ids) doDeselect(id);
        emitSelectionChange();
      });

      ctx.hooks.method("toggleSelect", (id: string | number): void => {
        resolveOnce(ctx);
        doToggle(id);
        emitSelectionChange();
      });

      ctx.hooks.method("selectAll", (): void => {
        if (mode !== "multiple") return;
        resolveOnce(ctx);
        doSelectAll();
        emitSelectionChange();
      });

      ctx.hooks.method("clearSelection", (): void => {
        doClear();
        emitSelectionChange();
      });

      ctx.hooks.method("getSelected", (): Array<string | number> => {
        return getSelectedArray(state.selected);
      });

      ctx.hooks.method("getSelectedItems", (): T[] => {
        return collectSelectedItems();
      });

      const selectAdjacent = (delta: 1 | -1): void => {
        resolveOnce(ctx);
        const nav = ctx.nav.get();
        // Layout plugins that own the item space (carousel's real total,
        // grid's item count) publish nav.total. Without it this is layout
        // space — groups counts headers, then skipHeaders walks off them.
        // Using the engine total under carousel walked every lap and wrapped.
        const total = nav.total ? nav.total() : getTotalFn();
        if (total === 0) return;
        moveFocus(state, delta, total, resolvedConfig.reverse);
        if (isGHFn || isDisabled) {
          state.focusedIndex = skipHeaders(state.focusedIndex, delta, total);
          if (state.focusedIndex < 0) return;
        }
        atLayout(state.focusedIndex, false);
        // Selection first so a synchronous reveal render already has the
        // new selected state. Reveal is a layout-aware operation with one
        // owner: nav.reveal (carousel, current virtual lap, no wrap), else
        // _scrollItemIntoView (groups sticky header, masonry lanes), else
        // nearest-edge scrollFocusIntoView. Never nothing — and never skip
        // because nav.navigate exists; that helper is the keyboard path,
        // which these methods do not call.
        if (state.focusedIndex >= 0) {
          if (nav.reveal) nav.reveal(state.focusedIndex);
          else scrollFocusIntoView(state.focusedIndex);
          setActiveDescendant(state.focusedIndex);
        }
        emitSelectionChange();
      };

      ctx.hooks.method("selectNext", (): void => {
        selectAdjacent(1);
      });

      ctx.hooks.method("selectPrevious", (): void => {
        selectAdjacent(-1);
      });

      // ── Internal methods (used by snapshots, sortable) ────────

      ctx.hooks.method("_seedSelection", (ids: Array<string | number>): void => {
        if (mode === "single") {
          if (ids.length === 1) state.selected.add(ids[0]!);
        } else {
          for (const id of ids) state.selected.add(id);
        }
      });

      ctx.hooks.method("_isFollowFocus", (): boolean => followFocus);

      ctx.hooks.method("_getFocusedId", (): string | number | undefined => {
        if (state.focusedIndex < 0) return undefined;
        return getDataItemAtLayout(state.focusedIndex)?.id;
      });

      // `keyboard`: the caller moved focus because of a key press (tree's arrows,
      // Home, End, type-ahead). The ring then stays visible and the active
      // descendant follows, exactly as for this plugin's own key moves. Without
      // it the move was treated like a click: with the default `focusOnClick`
      // the ring vanished, `_getFocusedIndex` answered -1, and the tree ignored
      // every further Left/Right until an up/down key revived the focus.
      // `"preserve"` is a restore, not a key and not a click: keep whatever
      // visibility the list already has, move the ring if it is showing, and
      // do not paint one on a list the user has never focused.
      ctx.hooks.method("_focusById", (id: string | number, keyboard?: boolean | "preserve"): void => {
        // Layout space: it scans entries for the one holding this id. The
        // two spaces differ only when a layout plugin is present, and that
        // also means resolveOnce() must have read the translators before the
        // emitted index is translated below.
        resolveOnce(ctx);
        const total = getTotalFn();
        for (let i = 0; i < total; i++) {
          if (isGHFn?.(i)) continue;
          const item = getDataItemAtLayout(i);
          if (item && item.id === id) {
            if (disabledAtLayout(i)) return;
            state.focusedIndex = i;
            if (keyboard !== "preserve") state.focusVisible = keyboard === true || focusOnClick;
            if (state.focusVisible) setActiveDescendant(i);
            else clearActiveDescendant();
            emitter.emit("focus:change", { id, index: toDataIndex(i) });
            forceRender();
            return;
          }
        }
      });

      // ── Loaded chunks: claim placeholders for every loaded item ──
      // The render state pass only claims the rows it paints. A selection made
      // before the items arrived therefore kept placeholder ids for every
      // loaded item off screen: getSelected() reported ids that no longer
      // stand for anything, and getSelectedItems() silently skipped those
      // items. A chunk reports its data offset, so each item's placeholder id
      // is known without a lookup.
      const offLoadEnd = emitter.on("load:end", ({ items, offset }): void => {
        if (offset === undefined) return;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item) continue;
          const di = offset + i;
          const ph = PLACEHOLDER_ID_PREFIX + di;
          if (isDisabled && (state.selected.has(item.id) || state.selected.has(ph)) && isDisabled(item, di)) {
            state.selected.delete(item.id);
            state.selected.delete(ph);
            selectedItemCache.delete(item.id);
            selectedItemCache.delete(ph);
            continue;
          }
          if (claimPlaceholderSelection(state.selected, di, item.id)) {
            selectedItemCache.set(item.id, item);
          }
        }
      });
      ctx.hooks.onDestroy(() => {
        onCommitFn = null;
        offLoadEnd();
      });
    },

    destroy(): void {
      selectedItemCache.clear();
    },
  };
}
