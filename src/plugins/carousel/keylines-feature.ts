/**
 * vlist — Carousel keylines feature
 *
 * Lays the `"multi"`, `"hero"` and `"hero-center"` variants out on Material 3
 * keylines (./keylines): large, medium and small slides fitted to the
 * container, each slide changing size between the keylines around it. Under
 * `"uncontained"` the slides keep the size the list gives them.
 *
 * Opt-in: `carousel({ variant: "hero", features: [carouselKeylines()] })`.
 * Without it those names keep their slot presets. Any other variant is left
 * to the plugin.
 */

import type { VListItem } from "../../types";
import { createKeylineLayout, placeInto, type KeylineVariant, type Placed } from "./keylines";
import type { CarouselFeature, CarouselHost, CarouselLayout } from "./host";

/** A small slide is this wide at least and at most (dp), unless `peek` says otherwise. */
const SMALL_MIN = 40;
const SMALL_MAX = 56;

/**
 * Material 3 layouts for `carousel()`.
 * @returns The feature, for the `features` list of `carousel()`
 */
export function carouselKeylines(): CarouselFeature {
  return <T extends VListItem>(host: CarouselHost<T>): void => {
    const { ctx, state, variant, gap } = host;
    const own = variant === "uncontained";
    if (!own && variant !== "multi" && variant !== "hero" && variant !== "hero-center") return;

    const isX = ctx.config.axis.primary === "x";
    const side = isX ? "width" : "height";
    // The size the list gives a slide, before any layout: what a large slide of multi-browse aims for.
    const spec = ctx.sizes.rawSpec;
    const preferred = typeof spec === "number" ? spec : state.totalItems > 0 ? ctx.sizes.cache.getSize(0) : 0;
    const reduceMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    const placed: Placed = { size: 0, center: 0 };
    const fixedPeek = (host.config.peek ?? "auto") !== "auto";

    host.layout = (containerSize: number): CarouselLayout | null => {
      // Slides of their own size, which do not change it on their way.
      if (own) return { pitch: 0, reach: 0, single: false };
      // `peek` is the width of a small slide; left to "auto" it is Material's range.
      const peek = fixedPeek ? host.peek(containerSize) : 0;
      // The strip has no ends and repeats its slides: there are always enough of them for every slot.
      const layout = createKeylineLayout(variant as KeylineVariant, containerSize, preferred, gap, Infinity, {
        minSmallSize: fixedPeek ? peek : SMALL_MIN,
        maxSmallSize: fixedPeek ? peek : SMALL_MAX,
      }, reduceMotion?.matches === true);
      if (!layout) return null;
      const fadeRange = layout.maxSize - layout.minSize;

      return {
        pitch: layout.pitch,
        reach: layout.to - layout.from,
        single: variant !== "multi",
        paint(position: number, shift: number, focal: number): void {
          const container = state.containerSize;
          for (let k = 0; k < state.visibleCount; k++) {
            const index = state.visibleIndices[k]!;
            const el = ctx.dom.renderedElement(index);
            if (!el) continue;
            const style = el.style;

            placeInto(layout, index, position, placed);
            const size = Math.max(0, Math.min(layout.itemSize, placed.size));
            // Both edges are rounded, not the size: neighbours keep the gap between them to the pixel.
            const start = Math.round(placed.center - size / 2);
            const visible = Math.round(placed.center + size / 2) - start;
            const offset = start + shift;

            // Outside the container there is nothing of it to draw, as in native scrolling.
            if (visible <= 0 || start >= container || start + visible <= 0) {
              style.display = "none";
            } else {
              style.display = "";
              style[side] = visible + "px";
              style.transform = `translate${isX ? "X" : "Y"}(${offset}px)`;
            }

            host.focus(el, offset, visible, shift);

            const ratio = size / layout.itemSize;
            const weight = fadeRange > 0 ? Math.min(1, Math.max(0, (size - layout.minSize) / fadeRange)) : 1;
            style.setProperty("--vlist-carousel-progress", (1 - weight).toFixed(3));
            style.setProperty("--vlist-carousel-offset", String(index - focal));
            style.setProperty("--vlist-carousel-role", ratio > 0.6 ? "large" : ratio > 0.3 ? "medium" : "small");
            style.setProperty("--vlist-carousel-role-weight", weight.toFixed(3));
            style.setProperty("--vlist-carousel-width", visible + "px");
            style.setProperty("--vlist-carousel-focal-width", layout.itemSize + "px");
          }
        },
      };
    };
  };
}
