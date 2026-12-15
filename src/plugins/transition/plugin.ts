/**
 * vlist — Transition Plugin
 *
 * FLIP-based enter/exit animations for insertItem and removeItem.
 * Without this plugin, insert/remove are instantaneous.
 *
 * Priority: 45 (before selection, after most layout plugins)
 */

import type { VListItem } from "../../types";
import type { VListPlugin, PluginContext } from "../../core/types";

// =============================================================================
// Config
// =============================================================================

export interface TransitionTiming {
  duration?: number;
  easing?: string;
}

export interface TransitionPluginConfig {
  duration?: number;
  easing?: string;
  insert?: TransitionTiming | false;
  remove?: TransitionTiming | false;
}

// =============================================================================
// Internals
// =============================================================================

interface ResolvedTiming {
  duration: number;
  easing: string;
}

const DEFAULT_DURATION = 200;
const MAX_DURATION = 1000;
const DEFAULT_EASING = "cubic-bezier(0.2, 0, 0, 1)";

function resolveTiming(
  base: { duration: number; easing: string },
  override?: TransitionTiming | false,
): ResolvedTiming | null {
  if (override === false) return null;
  return {
    duration: Math.min(override?.duration ?? base.duration, MAX_DURATION),
    easing: override?.easing ?? base.easing,
  };
}

// =============================================================================
// Factory
// =============================================================================

export function transition<T extends VListItem = VListItem>(
  config?: TransitionPluginConfig,
): VListPlugin<T> {
  const baseDuration = config?.duration ?? DEFAULT_DURATION;
  const baseEasing = config?.easing ?? DEFAULT_EASING;
  const base = { duration: baseDuration, easing: baseEasing };

  const removeTiming = resolveTiming(base, config?.remove);
  const insertTiming = resolveTiming(base, config?.insert);

  let removePending: (() => void) | null = null;
  let addPending: (() => void) | null = null;

  return {
    name: "transition",
    conflicts: ["grid", "table", "masonry"],
    priority: 45,

    setup(ctx: PluginContext<T>): void {
      const { emitter, scroll } = ctx;
      const sc = ctx.sizes.cache;
      const cfg = ctx.config;
      const dom = ctx.dom;
      const state = ctx.getState();
      const origin = cfg.reverse ? "bottom center" : "top center";
      const prop = cfg.axis.primary === "x" ? "translateX" : "translateY";
      const maxScroll = (): number => Math.max(0, sc.getTotalSize() + cfg.mainAxisPadding - state.containerSize);
      const clampScroll = (): void => {
        const delta = Math.min(0, maxScroll() - scroll.getPixelEquivalent());
        if (delta) ctx.scroll.shiftBy(delta);
      };
      const visualOffset = (logical: number, renderOrigin: number): number => Math.round(logical - renderOrigin);

      const toLayout = (ctx.hooks.get("_dataToLayoutIndex") as ((i: number) => number)) ?? null;
      const dataToLayout = (dataIndex: number): number =>
        toLayout ? toLayout(dataIndex) : dataIndex;

      const findById = (id: string | number): { el: HTMLElement | null; layoutIndex: number } => {
        const eid = String(id).replace(/"/g, '\\"');
        const el = dom.content.querySelector(`[data-id="${eid}"]`) as HTMLElement | null;
        const layoutIndex = el ? parseInt(el.dataset.index ?? "-1", 10) : -1;
        return { el, layoutIndex };
      };

      const commitStyles = (): void => {
        const children = dom.content.children;
        for (let i = 0; i < children.length; i++) {
          (children[i] as HTMLElement).style.transition = "none";
        }
        dom.content.offsetHeight;
        for (let i = 0; i < children.length; i++) {
          (children[i] as HTMLElement).style.transition = "";
        }
      };

      // ── Animated removeItem ──────────────────────────────────

      if (removeTiming) {
        const makeExitClone = (source: HTMLElement): HTMLElement => {
          const clone = source.cloneNode(true) as HTMLElement;
          clone.style.pointerEvents = "none";
          clone.style.overflow = "hidden";
          clone.removeAttribute("data-index");
          clone.removeAttribute("data-id");
          clone.removeAttribute("id");
          clone.removeAttribute("role");
          clone.removeAttribute("aria-selected");
          clone.setAttribute("aria-hidden", "true");
          clone.setAttribute("inert", "");
          const withId = clone.querySelectorAll("[id]");
          for (let i = 0; i < withId.length; i++) withId[i]!.removeAttribute("id");
          clone.classList.remove(`${cfg.classPrefix}-item--selected`);
          return clone;
        };

        const captureFocus = (): ((domOnly?: boolean) => void) => {
          const root = dom.root.getRootNode() as Document | ShadowRoot;
          const active = root.activeElement as HTMLElement | null;
          const row = active && active !== dom.content && dom.content.contains(active)
            ? active.closest?.("[data-index]") as HTMLElement | null
            : null;
          const domIdx = row ? parseInt(row.dataset?.index ?? "-1", 10) : -1;
          const fromChild = row !== null && active !== row;
          const focId = (ctx.hooks.get("_getFocusedId") as (() => string | number | undefined) | undefined)?.();
          const findIdx = (): number => {
            if (focId === undefined) return -1;
            // data() keeps its rows in dataManager, so ctx.items.all() is empty
            // there; its _getIndexById is the data-space lookup. Plain lists and
            // groups() fall back to the raw items array.
            const indexById = ctx.hooks.get("_getIndexById") as ((id: string | number) => number) | undefined;
            return indexById ? indexById(focId) : ctx.items.all().findIndex((it) => it.id === focId);
          };
          const vIdx = findIdx();
          return (domOnly?: boolean): void => {
            const doc = dom.root.ownerDocument;
            // Virtual focus is data-space: _getTotal excludes group headers
            // and data() reports the real count, while state.totalItems counts
            // layout entries under table() (and filtered rows under search()).
            const dataTotal = (ctx.hooks.get("_getTotal") as (() => number) | undefined)?.() ?? state.totalItems;
            if (!domOnly && focId !== undefined) {
              if (dataTotal <= 0) dom.content.removeAttribute("aria-activedescendant");
              else {
                const focusById = ctx.hooks.get("_focusById") as ((id: string | number, kb?: boolean | "preserve") => void) | undefined;
                const cur = findIdx();
                const at = Math.min(cur >= 0 ? cur : vIdx, dataTotal - 1);
                // groups() in table mode re-points ctx.items.at at layout entries
                // (headers included); everything else reads it in data space.
                const layoutAware = !!ctx.hooks.get("_getItemAtLayout");
                const target = cur >= 0 ? focId : ctx.items.at(layoutAware ? dataToLayout(at) : at)?.id;
                if (focusById && target !== undefined) focusById(target, "preserve");
              }
            }
            if (domIdx >= 0) {
              // DOM focus is layout-space (data-index), and under groups()
              // state.totalItems is the data count; the layout total counts
              // headers too.
              const gl = (ctx.hooks.get("getGroupLayout") as (() => { totalEntries?: number }) | undefined)?.();
              const layoutTotal = typeof gl?.totalEntries === "number" ? gl.totalEntries : state.totalItems;
              if (layoutTotal <= 0) return;
              // In a shadow root, activeElement is null whenever focus is
              // outside the tree (light DOM or another shadow host); fall back
              // to the document so focus the user moved is not stolen back.
              const cur = root.activeElement ?? doc.activeElement;
              if (cur && cur !== doc.body) return;
              const el = dom.renderedElement(Math.min(domIdx, layoutTotal - 1));
              if (el) ((fromChild ? el.querySelector<HTMLElement>(":is(button,input,select,textarea):not(:disabled),[href],[tabindex]:not([tabindex='-1'])") : null) ?? el).focus();
            }
          };
        };

        const removeItem = (id: string | number): boolean => {
          if (removePending) removePending();

          const restoreFocus = captureFocus();

          const found = findById(id);
          const layoutIndex = found.layoutIndex;
          const removedEl = found.el;
          const itemSize = layoutIndex >= 0 ? sc.getSize(layoutIndex) : 0;
          const originalOffset = layoutIndex >= 0 ? sc.getOffset(layoutIndex) : 0;

          if (!removedEl || layoutIndex < 0) {
            const result = ctx.items.removeById(id);
            if (result < 0) return false;
            clampScroll();
            ctx.render.force();
            commitStyles();
            emitter.emit("data:change", { type: "remove", id });
            restoreFocus();
            emitter.emit("remove:end", { id });
            return true;
          }

          // FIRST — clone before removal
          const exitClone = makeExitClone(removedEl);

          const oldScroll = scroll.getPixelEquivalent();

          // LAST — remove data + reconcile
          const result = ctx.items.removeById(id);
          if (result < 0) return false;
          clampScroll();
          ctx.render.force();
          commitStyles();
          emitter.emit("data:change", { type: "remove", id });
          restoreFocus();

          const scrollDelta = oldScroll - scroll.getPixelEquivalent();

          exitClone.style.zIndex = "1";
          dom.content.appendChild(exitClone);

          const rt = removeTiming;
          const animOptions: KeyframeAnimationOptions = { duration: rt.duration, easing: rt.easing };
          const renderOrigin = scroll.getRenderOrigin();
          const animations: Animation[] = [];

          const cloneStart = visualOffset(originalOffset - scrollDelta, renderOrigin);
          animations.push(exitClone.animate([
            { transform: `${prop}(${cloneStart}px) scaleY(1)`, opacity: 1, transformOrigin: origin },
            { transform: `${prop}(${visualOffset(originalOffset, renderOrigin)}px) scaleY(0)`, opacity: 0, transformOrigin: origin },
          ], animOptions));

          const allOnClamp = scrollDelta > 0;
          const itemChildren = dom.content.children;
          for (let i = 0; i < itemChildren.length; i++) {
            const el = itemChildren[i] as HTMLElement;
            if (el === exitClone) continue;
            const idx = parseInt(el.dataset?.index ?? "-1", 10);
            if (idx < 0 || (!allOnClamp && idx < layoutIndex)) continue;
            const newOffset = sc.getOffset(idx);
            const oldVisual = idx >= layoutIndex
              ? visualOffset(newOffset + itemSize - scrollDelta, renderOrigin)
              : visualOffset(newOffset - scrollDelta, renderOrigin);
            const newVisual = visualOffset(newOffset, renderOrigin);
            if (oldVisual === newVisual) continue;
            animations.push(el.animate([
              { transform: `${prop}(${oldVisual}px)` },
              { transform: `${prop}(${newVisual}px)` },
            ], animOptions));
          }

          let settled = false;
          const finalize = (): void => {
            if (settled) return;
            settled = true;
            removePending = null;
            exitClone.remove();
            for (const a of animations) {
              if (a.playState !== "finished") a.cancel();
            }
            restoreFocus(true);
            emitter.emit("remove:end", { id });
          };

          removePending = finalize;
          Promise.all(animations.map(a => a.finished)).then(finalize, finalize);
          setTimeout(finalize, rt.duration + 50);

          return true;
        };

        // ── Batch removeItems ──────────────────────────────────

        const removeItems = (ids: ReadonlyArray<string | number>): number => {
          if (ids.length === 0) return 0;
          if (ids.length === 1) return removeItem(ids[0]!) ? 1 : 0;

          if (removePending) removePending();
          if (addPending) addPending();

          const restoreFocus = captureFocus();

          const targets: Array<{
            id: string | number;
            layoutIndex: number;
            el: HTMLElement | null;
            size: number;
            offset: number;
          }> = [];

          for (const id of ids) {
            const found = findById(id);
            targets.push({
              id,
              layoutIndex: found.layoutIndex,
              el: found.el,
              size: found.layoutIndex >= 0 ? sc.getSize(found.layoutIndex) : 0,
              offset: found.layoutIndex >= 0 ? sc.getOffset(found.layoutIndex) : 0,
            });
          }

          targets.sort((a, b) => b.layoutIndex - a.layoutIndex);

          const clones: Array<{
            clone: HTMLElement;
            offset: number;
            size: number;
            layoutIndex: number;
          }> = [];

          for (const t of targets) {
            if (!t.el || t.layoutIndex < 0) continue;
            clones.push({ clone: makeExitClone(t.el), offset: t.offset, size: t.size, layoutIndex: t.layoutIndex });
          }

          const oldOffsetById = new Map<string, number>();
          const children = dom.content.children;
          for (let i = 0; i < children.length; i++) {
            const el = children[i] as HTMLElement;
            const elId = el.dataset?.id;
            const idx = parseInt(el.dataset?.index ?? "-1", 10);
            if (elId && idx >= 0) oldOffsetById.set(elId, sc.getOffset(idx));
          }

          const oldScroll = scroll.getPixelEquivalent();

          // Remove all items (descending order preserved)
          const removedIds: (string | number)[] = [];
          for (const t of targets) {
            const result = ctx.items.removeById(t.id);
            if (result >= 0) removedIds.push(t.id);
          }

          if (removedIds.length === 0) return 0;

          clampScroll();
          ctx.render.force();
          commitStyles();

          for (const rid of removedIds) {
            emitter.emit("data:change", { type: "remove", id: rid });
          }
          restoreFocus();

          if (clones.length === 0) {
            for (const rid of removedIds) emitter.emit("remove:end", { id: rid });
            return removedIds.length;
          }

          const scrollDelta = oldScroll - scroll.getPixelEquivalent();
          const rt = removeTiming;
          const animOptions: KeyframeAnimationOptions = { duration: rt.duration, easing: rt.easing };
          const renderOrigin = scroll.getRenderOrigin();
          const animations: Animation[] = [];

          clones.sort((a, b) => a.layoutIndex - b.layoutIndex);
          let removedSizeAbove = 0;
          for (const c of clones) {
            c.clone.style.zIndex = "1";
            dom.content.appendChild(c.clone);
            const cloneStart = visualOffset(c.offset - scrollDelta, renderOrigin);
            const shiftedEnd = visualOffset(c.offset - removedSizeAbove, renderOrigin);
            animations.push(c.clone.animate([
              { transform: `${prop}(${cloneStart}px) scaleY(1)`, opacity: 1, transformOrigin: origin },
              { transform: `${prop}(${shiftedEnd}px) scaleY(0)`, opacity: 0, transformOrigin: origin },
            ], animOptions));
            removedSizeAbove += c.size;
          }

          const cloneSet = new Set(clones.map(c => c.clone));
          const itemChildren = dom.content.children;
          for (let i = 0; i < itemChildren.length; i++) {
            const el = itemChildren[i] as HTMLElement;
            if (cloneSet.has(el)) continue;
            const elId = el.dataset?.id;
            const idx = parseInt(el.dataset?.index ?? "-1", 10);
            if (!elId || idx < 0) continue;
            const oldOffset = oldOffsetById.get(elId);
            if (oldOffset === undefined) continue;
            const newOffset = sc.getOffset(idx);
            const oldVisual = visualOffset(oldOffset - scrollDelta, renderOrigin);
            const newVisual = visualOffset(newOffset, renderOrigin);
            if (oldVisual === newVisual) continue;
            animations.push(el.animate([
              { transform: `${prop}(${oldVisual}px)` },
              { transform: `${prop}(${newVisual}px)` },
            ], animOptions));
          }

          let settled = false;
          const finalize = (): void => {
            if (settled) return;
            settled = true;
            removePending = null;
            for (const { clone } of clones) clone.remove();
            for (const a of animations) {
              if (a.playState !== "finished") a.cancel();
            }
            restoreFocus(true);
            for (const rid of removedIds) emitter.emit("remove:end", { id: rid });
          };

          removePending = finalize;
          Promise.all(animations.map(a => a.finished)).then(finalize, finalize);
          setTimeout(finalize, rt.duration + 50);

          return removedIds.length;
        };

        ctx.hooks.method("removeItem", removeItem);
        ctx.hooks.method("removeItems", removeItems);
      }

      // ── Animated insertItem ────────────────────────────────────

      if (insertTiming) {
        const insertItem = (item: T, index?: number): void => {
          if (addPending) addPending();
          if (removePending) removePending();

          const insertDataIndex = index ?? 0;

          const oldOffsetById = new Map<string, number>();
          const children = dom.content.children;
          for (let i = 0; i < children.length; i++) {
            const el = children[i] as HTMLElement;
            const id = el.dataset?.id;
            const idx = parseInt(el.dataset?.index ?? "-1", 10);
            if (id && idx >= 0) oldOffsetById.set(id, sc.getOffset(idx));
          }

          const oldScroll = scroll.getPixelEquivalent();
          const oldMaxScroll = maxScroll();
          const wasAtEnd = oldScroll >= oldMaxScroll - 1;

          ctx.items.insertAt(item, insertDataIndex);
          ctx.render.force();
          commitStyles();
          emitter.emit("data:change", { type: "insert", id: item.id });

          let scrollDelta = scroll.getPixelEquivalent() - oldScroll;
          const postInsertLayoutIndex = dataToLayout(insertDataIndex);

          if (cfg.reverse && scrollDelta === 0 && wasAtEnd) {
            const target = maxScroll();
            ctx.scroll.shiftBy(target - scroll.getPixelEquivalent());
            scrollDelta = target - oldScroll;
            if (scrollDelta > 0) {
              ctx.render.force();
              commitStyles();
            }
          }

          const newEl = ctx.dom.renderedElement(postInsertLayoutIndex);
          const at = insertTiming;
          const animOptions: KeyframeAnimationOptions = { duration: at.duration, easing: at.easing };
          const renderOrigin = scroll.getRenderOrigin();
          const animations: Animation[] = [];

          if (newEl) {
            const newOffset = sc.getOffset(postInsertLayoutIndex);
            animations.push(newEl.animate([
              { transform: `${prop}(${visualOffset(newOffset, renderOrigin)}px) scaleY(0)`, opacity: 0, transformOrigin: origin },
              { transform: `${prop}(${visualOffset(newOffset, renderOrigin)}px) scaleY(1)`, opacity: 1, transformOrigin: origin },
            ], animOptions));
          }

          const postChildren = dom.content.children;
          for (let i = 0; i < postChildren.length; i++) {
            const el = postChildren[i] as HTMLElement;
            if (el === newEl) continue;
            const id = el.dataset?.id;
            const idx = parseInt(el.dataset?.index ?? "-1", 10);
            if (!id || idx < 0) continue;
            const oldOffset = oldOffsetById.get(id);
            if (oldOffset === undefined) continue;
            const newOffset = sc.getOffset(idx);
            const visualOld = visualOffset(oldOffset + scrollDelta, renderOrigin);
            const visualNew = visualOffset(newOffset, renderOrigin);
            if (visualOld === visualNew) continue;
            animations.push(el.animate([
              { transform: `${prop}(${visualOld}px)` },
              { transform: `${prop}(${visualNew}px)` },
            ], animOptions));
          }

          if (animations.length === 0) return;

          let settled = false;
          const finalize = (): void => {
            if (settled) return;
            settled = true;
            addPending = null;
            for (const a of animations) {
              if (a.playState !== "finished") a.cancel();
            }
          };
          addPending = finalize;
          Promise.all(animations.map(a => a.finished)).then(finalize, finalize);
          setTimeout(finalize, at.duration + 50);
        };

        ctx.hooks.method("insertItem", insertItem);
      }
    },

    destroy(): void {
      if (removePending) removePending();
      if (addPending) addPending();
    },
  };
}
