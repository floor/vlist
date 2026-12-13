/**
 * vlist — carousel keylines
 *
 * The Material 3 layouts: how many large, medium and small slides fit a
 * container and how wide each is, and where a slide is drawn as the strip
 * moves under them.
 */

import { describe, expect, test } from "bun:test";
import { createKeylineLayout, placeInto } from "../../../src/plugins/carousel/keylines";
import type { KeylineLayout, KeylineVariant, Placed } from "../../../src/plugins/carousel/keylines";

/** Material's range for a small slide. */
const RULES = { minSmallSize: 40, maxSmallSize: 56 };

function layoutOf(
  variant: KeylineVariant,
  container: number,
  options: { preferred?: number; gap?: number; small?: number; reduced?: boolean } = {},
): KeylineLayout {
  const rules = options.small ? { minSmallSize: options.small, maxSmallSize: options.small } : RULES;
  const layout = createKeylineLayout(variant, container, options.preferred ?? 240, options.gap ?? 8, Infinity, rules, options.reduced ?? false);
  if (!layout) throw new Error("no layout");
  return layout;
}

/** The slides that show in the container at a position, as [start, end], in order. */
function shown(layout: KeylineLayout, position: number, container: number): [number, number][] {
  const placed: Placed = { size: 0, center: 0 };
  const edges: [number, number][] = [];
  const first = Math.floor(position / layout.pitch) - 6;
  for (let index = first; index < first + 16; index++) {
    placeInto(layout, index, position, placed);
    const start = placed.center - placed.size / 2;
    const end = placed.center + placed.size / 2;
    if (end > 0.5 && start < container - 0.5) edges.push([start, end]);
  }
  return edges.sort((a, b) => a[0] - b[0]);
}

/** Sizes of the slides in view, to the pixel. */
const sizes = (edges: [number, number][]): number[] => edges.map(([start, end]) => Math.round(end - start));

describe("carousel keylines: the layout at rest", () => {
  test("hero: one large slide and one small one fill the container, a gap apart", () => {
    const layout = layoutOf("hero", 438);
    expect(layout.itemSize).toBe(390);
    expect(layout.pitch).toBe(398);
    const edges = shown(layout, 0, 438);
    expect(edges).toEqual([[0, 390], [398, 438]]);
  });

  test("hero-center: the large slide sits between two small ones", () => {
    const layout = layoutOf("hero-center", 438);
    expect(layout.itemSize).toBe(342);
    const edges = shown(layout, 0, 438);
    expect(edges).toEqual([[0, 40], [48, 390], [398, 438]]);
    // The slide the carousel is on is the large one, not the one at the start.
    const placed: Placed = { size: 0, center: 0 };
    placeInto(layout, 0, 0, placed);
    expect(placed.size).toBe(342);
    expect(placed.center).toBe(219);
  });

  test("multi: a large, a medium and a small slide, the large one as wide as the list asks", () => {
    const layout = layoutOf("multi", 438, { preferred: 240 });
    expect(layout.itemSize).toBe(240);
    expect(layout.pitch).toBe(248);
    expect(sizes(shown(layout, 0, 438))).toEqual([240, 142, 40]);
    const edges = shown(layout, 0, 438);
    expect(edges[0]![0]).toBe(0);
    expect(edges[2]![1]).toBe(438);
  });

  test("multi: a wider container shows more large slides, still filling it", () => {
    const layout = layoutOf("multi", 900, { preferred: 240 });
    const edges = shown(layout, 0, 900);
    expect(sizes(edges)).toEqual([235, 235, 235, 122, 40]);
    expect(edges[0]![0]).toBeCloseTo(0, 6);
    expect(edges[edges.length - 1]![1]).toBeCloseTo(900, 6);
  });

  test("multi: a container too narrow for the large slide it asks for gives it what the small one leaves", () => {
    const layout = layoutOf("multi", 200, { preferred: 240 });
    expect(sizes(shown(layout, 0, 200))).toEqual([152, 40]);
  });

  test("a small slide of a set width: the large one takes the rest", () => {
    const layout = layoutOf("hero", 438, { small: 64 });
    expect(shown(layout, 0, 438)).toEqual([[0, 366], [374, 438]]);
  });

  test("without a gap the slides touch", () => {
    const layout = layoutOf("multi", 438, { gap: 0 });
    expect(layout.pitch).toBe(layout.itemSize);
    const edges = shown(layout, 0, 438);
    expect(sizes(edges)).toEqual([240, 148, 50]);
    for (let i = 1; i < edges.length; i++) expect(edges[i]![0]).toBeCloseTo(edges[i - 1]![1], 6);
  });

  test("under reduced motion every slide is one size: a hero fills the container, a multi-browse keeps its own", () => {
    const hero = layoutOf("hero", 438, { reduced: true });
    expect(hero.itemSize).toBe(438);
    expect(shown(hero, 0, 438)).toEqual([[0, 438]]);
    const multi = layoutOf("multi", 438, { reduced: true });
    expect(multi.itemSize).toBe(240);
    const edges = shown(multi, 0, 438);
    expect(edges[0]).toEqual([0, 240]);
    // The second is cut by the container's end, not made smaller to fit.
    expect(edges[1]![0]).toBe(248);
  });

  test("a container with no size has nothing to lay out", () => {
    expect(createKeylineLayout("hero", 0, 240, 8, Infinity, RULES, false)).toBeNull();
    expect(createKeylineLayout("multi", -10, 240, 8, Infinity, RULES, false)).toBeNull();
    expect(createKeylineLayout("multi", Number.NaN, 240, 8, Infinity, RULES, false)).toBeNull();
  });
});

describe("carousel keylines: a slide on its way", () => {
  test("a pitch further, the layout is the same one, a slide on", () => {
    for (const variant of ["hero", "hero-center", "multi"] as const) {
      const layout = layoutOf(variant, 438);
      const rest = shown(layout, 0, 438);
      for (const stops of [1, 2, 7, -3]) {
        const moved = shown(layout, stops * layout.pitch, 438);
        expect(moved.length).toBe(rest.length);
        for (let i = 0; i < rest.length; i++) {
          expect(moved[i]![0]).toBeCloseTo(rest[i]![0], 6);
          expect(moved[i]![1]).toBeCloseTo(rest[i]![1], 6);
        }
      }
    }
  });

  test("between two stops the slides in view stay a gap apart and fill the container: none overlaps, none leaves a hole", () => {
    for (const [variant, container, gap] of [["hero", 438, 8], ["hero-center", 438, 8], ["multi", 438, 8], ["multi", 900, 8], ["multi", 438, 0]] as const) {
      const layout = layoutOf(variant, container, { gap });
      for (let step = 0; step <= 40; step++) {
        const edges = shown(layout, (layout.pitch * step) / 40, container);
        // The next slide comes in a gap behind: at most that, and the half pixel `shown` leaves out, is empty at an edge.
        expect(edges[0]![0]).toBeLessThanOrEqual(gap + 0.5);
        expect(edges[edges.length - 1]![1]).toBeGreaterThanOrEqual(container - gap - 0.5);
        for (let i = 1; i < edges.length; i++) {
          expect(edges[i]![0] - edges[i - 1]![1]).toBeCloseTo(gap, 6);
        }
      }
    }
  });

  test("the slide leaving the large slot shrinks as the next one grows into it, each all the way", () => {
    const layout = layoutOf("hero", 438);
    const leaving: Placed = { size: 0, center: 0 };
    const arriving: Placed = { size: 0, center: 0 };
    let leavingBefore = Infinity;
    let arrivingBefore = 0;
    for (let step = 0; step <= 20; step++) {
      const position = (layout.pitch * step) / 20;
      placeInto(layout, 0, position, leaving);
      placeInto(layout, 1, position, arriving);
      expect(leaving.size).toBeLessThanOrEqual(leavingBefore);
      expect(arriving.size).toBeGreaterThanOrEqual(arrivingBefore);
      leavingBefore = leaving.size;
      arrivingBefore = arriving.size;
    }
    expect(arriving.size).toBe(390);
    // Gone past the start: what is left of it is the anchor's sliver, outside.
    expect(leaving.size).toBe(layout.minSize);
    expect(leaving.center + leaving.size / 2).toBeLessThanOrEqual(0);
  });

  test("far outside the container a slide is outside it, on its own side", () => {
    const layout = layoutOf("multi", 438);
    const placed: Placed = { size: 0, center: 0 };
    placeInto(layout, 40, 0, placed);
    expect(placed.center - placed.size / 2).toBeGreaterThanOrEqual(438);
    placeInto(layout, -40, 0, placed);
    expect(placed.center + placed.size / 2).toBeLessThanOrEqual(0);
  });
});
