/**
 * vlist — A11y Plugin
 *
 * Baseline keyboard navigation, single-select, focus management, and ARIA.
 * Extracted from createVList() so it tree-shakes when selection() is used.
 *
 * Priority 55 — runs after selection (50). If selection already set
 * itemStateFn, this plugin becomes a no-op.
 */

import type { VListItem, ItemState } from "../../types";
import type { VListPlugin, PluginContext } from "../../core/types";
import { retainFocus, syncActiveDescendant } from "./focus";
import { clampPageTarget } from "../../utils/grid-nav";

export interface A11yPluginConfig<T extends VListItem = VListItem> {
  /**
   * Whether this plugin handles arrow/Home/End/PageUp-Down/Enter/Space
   * keyboard navigation. Default true. Set false to keep click-selection,
   * focus management, and ARIA while letting an outer system own keyboard
   * navigation (e.g. a global, focus-independent hotkey layer).
   */
  keyboard?: boolean;
  /**
   * Return true to keep this item out of selection and off the active option.
   * `index` is the data index. Same rule as `selection({ isDisabled })`:
   * called when a click or key tries to select or move onto the item, not
   * while the list scrolls. This plugin does not set `aria-disabled`; paint
   * that on the row in the item template. When every item returns true,
   * nothing is selected and no option is active.
   */
  isDisabled?: (item: T, index: number) => boolean;
}

export function a11y<T extends VListItem = VListItem>(
  config?: A11yPluginConfig<T>,
): VListPlugin<T> {
  const keyboard = config?.keyboard ?? true;
  const isDisabled = config?.isDisabled;
  let activeDom: PluginContext<T>["dom"] | null = null;
  let activeId = "";
  let activeAttached = false;
  return {
    name: "a11y",
    priority: 55,

    hooks: {
      onCommit(): void {
        if (activeId) activeAttached = syncActiveDescendant(activeDom!, activeId, activeAttached);
      },
    },

    setup(ctx: PluginContext<T>): void {
      if (ctx.render.getStateFn()) return;

      ctx.dom.enableListbox();
      const dom = activeDom = ctx.dom;
      const config = ctx.config;
      const sizeCache = ctx.sizes.cache;
      const engineState = ctx.getState();
      const emitter = ctx.emitter;
      const itemIdPrefix = `${config.idPrefix}-item-`;
      const liveRegion = dom.liveRegion;
      // The element that takes focus — the content when enableListbox() could
      // give it a tabindex, the root otherwise (a table's content is a
      // rowgroup). The table plugin puts the tab stop on that root for either
      // focus owner, and the click path below, the focus-in that rings a row
      // and cleanup all use this one rule. #352
      const focusTarget = dom.content.hasAttribute("tabindex") ? dom.content : dom.root;

      let focusIdx = -1;
      let focusVis = false;
      let selId: string | number | undefined;
      let selIdx = -1;
      // The layout index `aria-activedescendant` currently names (-1: the
      // attribute is absent). Every write below keeps it in step, so the
      // state pass can tell whether a re-derived id is already in the DOM by
      // comparing two numbers — no string built on a frame that changes
      // nothing.
      let activeLayoutIdx = -1;

      const setActive = (li: number): void => {
        activeLayoutIdx = li;
        activeAttached = li >= 0;
        if (activeAttached) dom.content.setAttribute("aria-activedescendant", activeId = itemIdPrefix + li);
        else { activeId = ""; dom.content.removeAttribute("aria-activedescendant"); }
      };

      // ── Index spaces ────────────────────────────────────────────
      // A layout plugin renders in a space of its own and says so through the
      // translators it publishes: groups() counts a header entry per group,
      // carousel() a lap, table() a header row. That space is what the DOM's
      // `data-index` and the rendered ids carry, and what the renderer hands
      // to setStateFn. Everything kept here — focusIdx, selIdx, the indices
      // in focus:change and selection:change, the live-region count, the
      // items looked up — is the DATA space, which is what `_getFocusedIndex`
      // promises a plugin that reads it. So translate at every touch of the
      // other space, as selection() does (selection/plugin.ts `toDataIndex`)
      // and as the ARIA position pass does (rendering/aria.ts).
      //
      // The translators are published before the first render, so they are
      // resolved lazily and once. The table-mode getter is not: groups() in
      // table mode re-points ctx.items from a microtask, so getItem() asks for
      // it at each call (see below, #396).
      let spacesResolved = false;
      let l2dFn: ((i: number) => number) | undefined;
      let d2lFn: ((i: number) => number) | undefined;
      let dataTotalFn: (() => number) | undefined;

      const resolveSpaces = (): void => {
        if (spacesResolved) return;
        spacesResolved = true;
        const g = ctx.hooks.get;
        l2dFn = g("_layoutToDataIndex") as typeof l2dFn;
        d2lFn = g("_dataToLayoutIndex") as typeof d2lFn;
        dataTotalFn = g("_getTotal") as () => number;
      };

      /** A rendered index → the item index it stands for (-1: no item). */
      const toDataIndex = (layoutIndex: number): number => {
        resolveSpaces();
        return l2dFn ? l2dFn(layoutIndex) : layoutIndex;
      };

      /** An item index → the rendered index it is painted at. */
      const toLayoutIndex = (dataIndex: number): number => {
        resolveSpaces();
        return d2lFn ? d2lFn(dataIndex) : dataIndex;
      };

      const getItem = (i: number): T | undefined => {
        resolveSpaces();
        // ctx.items.at() already routes through data()'s getFn, which takes
        // data indices. groups() in table mode re-points it at its render
        // entries, headers included, so there a data index is translated to
        // the layout row that paints it. That re-point lands in a microtask —
        // a key activation which resolved the spaces before it must not keep
        // reading the data-space getter afterwards (#396) — so ask at the call.
        const layoutAware = !!ctx.hooks.get("_getItemAtLayout");
        return ctx.items.at(layoutAware ? toLayoutIndex(i) : i);
      };
      // The count of items, not of rendered entries — carousel inflates the
      // engine total to its laps and groups counts its headers. Plugins that
      // know better publish _getTotal; with none, the two spaces coincide.
      const getTotal = (): number => {
        resolveSpaces();
        return dataTotalFn ? dataTotalFn() : engineState.totalItems;
      };

      const _focusEvt = { id: 0 as string | number, index: 0 };
      const _selEvt = { selected: [] as Array<string | number>, items: [] as T[] };

      const syncFocus = (): void => {
        const t = getTotal();
        if (focusIdx >= t) focusIdx = t - 1;
        if (!focusVis || focusIdx < 0) return;
        const li = toLayoutIndex(focusIdx);
        if (li === activeLayoutIdx) return;
        setActive(li);
      };

      ctx.render.setStateFn((_i: number, is: ItemState): void => {
        syncFocus();
        // `_i` is the render index, one header per group under groups().
        const di = _i >= 0 ? toDataIndex(_i) : -1;
        is.selected = di >= 0 && selIdx === di;
        is.focused = di >= 0 && focusVis && focusIdx === di;
      });

      // tree() treats a state function as an external focus owner and then
      // reads these. Without them ArrowLeft, ArrowRight, "*" and type-ahead
      // see no focused row and return.
      ctx.hooks.method("_getFocusedIndex", (): number => (focusVis ? focusIdx : -1));
      // The same focus in the space the renderer paints in — table() rings a
      // row by comparing it to the render index, and groups() counts a header
      // entry per group. A layout reader prefers this; the hook above keeps
      // its promise (a data index) for tree(), which navigates data space.
      ctx.hooks.method("_getFocusedLayoutIndex", (): number => (focusVis ? toLayoutIndex(focusIdx) : -1));
      // table() paints focus itself and never calls the per-row state function
      // above, so the attribute re-derivation behind it cannot run there. A
      // renderer that paints focus itself calls this once per frame, before it
      // reads the layout hook: a layout that re-groups under a still focus
      // moves the item to another layout index while the attribute still names
      // the old one. The compare is two numbers; the id is built only on the
      // frame the index actually moved.
      ctx.hooks.method("_syncFocusState", syncFocus);
      ctx.hooks.method("_getFocusedId", (): string | number | undefined => {
        if (focusIdx < 0) return undefined;
        return getItem(focusIdx)?.id;
      });
      ctx.hooks.method("_focusById", (id: string | number, keyboard?: boolean | "preserve"): void => {
        const total = getTotal();
        for (let i = 0; i < total; i++) {
          const it = getItem(i);
          if (!it || it.id !== id) continue;
          if (isDisabled?.(it, i)) return;
          focusIdx = i;
          if (keyboard !== "preserve") focusVis = keyboard === true;
          setActive(focusVis ? toLayoutIndex(i) : -1);
          _focusEvt.id = id;
          _focusEvt.index = i;
          emitter.emit("focus:change", _focusEvt);
          ctx.render.force();
          return;
        }
      });

      function announce(message: string): void {
        liveRegion.textContent = "";
        liveRegion.textContent = message;
      }

      /** Whether the item at `i` is a group header (a missing item is not). */
      const isHeader = (i: number): boolean =>
        !!(getItem(i) as Record<string, unknown> | undefined)?.__groupHeader;

      const blocked = (i: number): boolean => {
        if (isHeader(i)) return true;
        if (!isDisabled) return false;
        const it = getItem(i);
        return !!it && isDisabled(it, i);
      };

      const skip = (from: number, step: number, total: number): number => {
        // A grid row is `nav.ud` items. Walking by 1 leaves the column.
        const d = step || 1;
        let i = from;
        while (i >= 0 && i < total && blocked(i)) i += d;
        if (i < 0 || i >= total) {
          i = from - d;
          while (i >= 0 && i < total && blocked(i)) i -= d;
        }
        if (i >= 0 && i < total && !blocked(i)) return i;
        // Out of range. Without isDisabled this is the old header fallback.
        return isDisabled ? -1 : from;
      };

      const scrollIntoView = (idx: number): void => {
        const nav = ctx.nav.get();
        // The layout that owns the scroll tells us where the item really is.
        // Masonry lanes and a sticky group header are not a prefix sum, and
        // carousel reveals inside the current lap. A prefix sum leaves the
        // focused cell below the fold and the active descendant unmounted.
        if (nav.reveal) {
          // carousel's reveal takes the logical item index, as nav.navigate
          // hands back — the index this plugin carries.
          nav.reveal(idx);
          return;
        }
        const reveal = ctx.hooks.get("_scrollItemIntoView") as ((index: number) => void) | undefined;
        if (reveal) {
          // groups() publishes this in its layout space (a sticky header is an
          // entry, and it scrolls to the rendered row). masonry() and page()
          // publish the item space, where the translation is the identity.
          ctx.scroll.cancel();
          reveal(toLayoutIndex(idx));
          return;
        }
        const li = toLayoutIndex(idx);
        const ci = nav.scrollIndex ? nav.scrollIndex(li) : li;
        const off = sizeCache.getOffset(ci);
        const sz = sizeCache.getSize(ci);
        const sp = ctx.scroll.getPixelEquivalent();
        const cs = engineState.containerSize;
        const sP = config.startPadding;
        const eP = config.endPadding;
        const adjTop = off + sP;
        const adjBot = adjTop + sz;

        // An item whose size plus either padding exceeds the viewport fits
        // neither alignment: bottom-aligned leaves its top above the viewport,
        // so the next focus-in takes the top branch; top-aligned leaves its
        // bottom below, so the one after takes the bottom branch — the two
        // flip on every focus cycle (#31). Pin such an item to its start,
        // which is where native scrollIntoView({ block: "start" }) settles
        // for a target that does not fit.
        let pos = sp;
        if (sz + sP > cs && sz + eP > cs) pos = Math.max(0, off);
        else if (adjTop < sp) pos = Math.max(0, off);
        else if (adjBot > sp + cs) pos = adjBot + eP - cs;

        if (pos !== sp) {
          ctx.scroll.setPixelEquivalent(pos);
        }
      };

      const commit = (idx: number, scroll: boolean): void => {
        // Rows are identified by their render index — groups() derives the id
        // from the layout index — so the active descendant needs that one back.
        setActive(toLayoutIndex(idx));
        if (scroll) scrollIntoView(idx);
        ctx.render.force();
      };

      const move = (next: number): void => {
        focusIdx = next;
        focusVis = true;
        commit(next, true);
        const it = getItem(next);
        if (it) {
          _focusEvt.id = it.id;
          _focusEvt.index = next;
          emitter.emit("focus:change", _focusEvt);
          announce(`Item ${next + 1} of ${getTotal()}`);
        }
      };

      const select = (idx: number, kbd: boolean): void => {
        const it = getItem(idx);
        if (it && isDisabled?.(it, idx)) return;
        focusIdx = idx;
        if (kbd) focusVis = true;
        if (it && selId === it.id) {
          selId = undefined;
          selIdx = -1;
        } else {
          selId = it?.id;
          selIdx = it ? idx : -1;
        }
        commit(idx, kbd);
        if (selId !== undefined && it && selId === it.id) {
          _selEvt.selected[0] = selId;
          _selEvt.selected.length = 1;
          _selEvt.items[0] = it;
          _selEvt.items.length = 1;
          announce(`Selected, item ${idx + 1} of ${getTotal()}`);
        } else {
          _selEvt.selected.length = 0;
          _selEvt.items.length = 0;
          announce(`Deselected`);
        }
        emitter.emit("selection:change", _selEvt);
      };

      // ── Focus handlers ──────────────────────────────────────────

      const restoringFocus = retainFocus(ctx, (): void => {
        focusVis = false;
        setActive(-1);
        ctx.render.force();
      });
      const onFocusIn = (): void => {
        if (engineState.destroyed || restoringFocus()) return;
        if (!focusTarget.matches(":focus-visible")) return;
        const t = getTotal();
        if (t === 0) return;
        let tgt = focusIdx >= 0 ? Math.min(focusIdx, t - 1) : 0;
        tgt = skip(tgt, 1, t);
        if (tgt < 0) return;
        move(tgt);
      };

      focusTarget.addEventListener("focusin", onFocusIn);

      // ── Keyboard handler ────────────────────────────────────────
      // Skipped when keyboard:false — click-selection, focus, and ARIA stay
      // active, but keyboard navigation is left to an outer system.

      if (keyboard) ctx.hooks.onKeydown((e: KeyboardEvent): void => {
        if (engineState.destroyed) return;
        const total = getTotal();
        if (total === 0) return;
        const p = focusIdx;
        let n = p;

        if (e.key === " " || e.key === "Enter") {
          if (p >= 0) {
            const it = getItem(p);
            if (it && !(it as Record<string, unknown>).__groupHeader) {
              select(p, true);
            }
          }
          e.preventDefault();
          return;
        }

        const nav = ctx.nav.get();
        if (nav.navigate) {
          switch (e.key) {
            case "ArrowUp": case "ArrowDown": case "ArrowLeft": case "ArrowRight":
            case "PageUp": case "PageDown": case "Home": case "End":
              n = nav.navigate(p, e.key, total);
              break;
            default: return;
          }
        } else {
          const ud = nav.ud || 1;
          const lr = nav.lr;
          const isX = config.axis.primary === "x";
          const lane = (d: number): number => (Math.abs(d) > 1 && p >= 0 ? clampPageTarget(p + d, p, Math.abs(d), total) : p + d);
          switch (e.key) {
            // A step of more than one item is a row (or, sideways in a
            // horizontal grid, a column): it keeps its lane at the edges
            // instead of clamping to the corner, as the page keys do (#60).
            case "ArrowUp":    if (isX && !lr) return; n = lane(-(isX ? lr : ud)); break;
            case "ArrowDown":  if (isX && !lr) return; n = lane(isX ? lr : ud); break;
            case "ArrowLeft":  if (!isX && !lr) return; n = lane(-(isX ? ud : lr)); break;
            case "ArrowRight": if (!isX && !lr) return; n = lane(isX ? ud : lr); break;
            case "PageUp":
            case "PageDown": {
              // The cache is indexed by the rendered entry — groups() counts a
              // header per group — while `p` is a data index. Asking for `p`
              // read the sticky first header's entry, which groups() reports
              // as size 0 (groups/layout.ts), so the page divided to Infinity
              // and clamped to the last item. Size the page from the row that
              // paints the focused item instead. A zero size (an entry that has
              // not been measured yet) pages one row rather than Infinity.
              const entry = nav.scrollIndex ? nav.scrollIndex(p) : toLayoutIndex(p);
              const sz = sizeCache.getSize(Math.max(0, entry));
              const visRows = sz > 0 ? Math.max(1, Math.floor(engineState.containerSize / sz)) : 1;
              const delta = visRows * ud;
              // Column-preserving clamp so a page move at the top/bottom row
              // stays in the same column rather than jumping to the corner
              // (Home/End). #60
              n = clampPageTarget(e.key === "PageUp" ? p - delta : p + delta, p, ud, total);
              break;
            }
            case "Home": n = 0; break;
            case "End": n = total - 1; break;
            default: return;
          }
        }

        if (n < 0) n = 0;
        else if (n >= total) n = total - 1;

        e.preventDefault();
        const forward = n >= p ? 1 : -1;
        let step = forward;
        if (isDisabled) {
          if (nav.navigate) {
            const stepKey = e.key === "PageDown" ? "ArrowDown" : e.key === "PageUp" ? "ArrowUp" : e.key;
            let guard = total;
            while (guard-- > 0 && blocked(n)) {
              const nxt = nav.navigate(n, stepKey, total);
              const clamped = nxt < 0 ? 0 : nxt >= total ? total - 1 : nxt;
              if (clamped === n) {
                step = stepKey === "ArrowUp" || stepKey === "ArrowLeft" || stepKey === "Home" ? -1 : 1;
                break;
              }
              n = clamped;
            }
          } else {
            const ud = nav.ud || 1;
            const lr = nav.lr || 1;
            const isX = config.axis.primary === "x";
            if (e.key === "ArrowUp" || e.key === "ArrowDown") step = forward * (isX ? lr : ud);
            else if (e.key === "ArrowLeft" || e.key === "ArrowRight") step = forward * (isX ? ud : lr);
            else if (e.key === "PageUp" || e.key === "PageDown") step = forward * ud;
          }
        }
        n = skip(n, step, total);
        if (n >= 0 && n !== p) move(n);
      });

      // ── Click handler ───────────────────────────────────────────

      ctx.hooks.onClick((e: MouseEvent): void => {
        if (engineState.destroyed) return;
        const el = (e.target as HTMLElement).closest("[data-index]") as HTMLElement | null;
        if (!el) return;
        const layoutIdx = +el.dataset.index!;
        if (layoutIdx < 0) return;
        const idx = toDataIndex(layoutIdx);
        const it = idx >= 0 ? getItem(idx) : undefined;
        // A disabled row is a no-op: no focus, no focusVis change. A header
        // still takes the tab stop (#352) and is never selected.
        if (it && !(it as Record<string, unknown>).__groupHeader && isDisabled?.(it, idx)) return;
        // A click on any rendered row is a click into the list: it takes focus
        // even when the row is not a selection target. The attribute is a
        // layout index under groups()/table()/carousel(), where a group header
        // row maps to no item (-1) — so focus the list before translating, and
        // the #352 promise (a click in any layout lands focus on the tab stop)
        // holds without a header ever being selected. #381
        focusVis = false;
        focusTarget.focus({ preventScroll: true });
        if (idx < 0) return;
        if (!it || (it as Record<string, unknown>).__groupHeader) return;
        select(idx, false);
      });

      // ── Cleanup ─────────────────────────────────────────────────

      ctx.hooks.onDestroy(() => {
        activeId = "";
        focusTarget.removeEventListener("focusin", onFocusIn);
      });
    },
  };
}
