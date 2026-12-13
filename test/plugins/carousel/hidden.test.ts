/**
 * vlist/carousel — a carousel with no size along its axis
 *
 * A carousel in a closed tab or a hidden panel has no width. It keeps the slide
 * it is on, and is laid out for its container once it has one: at creation, and
 * through a hide and a show. Nothing it is asked meanwhile leaves a movement
 * that never ends.
 *
 * Every test is serial: the fixture (test/helpers/carousel-rig) owns
 * `HTMLElement.prototype` geometry, `requestAnimationFrame`,
 * `cancelAnimationFrame`, `performance.now` and `ResizeObserver`, which are one
 * per process.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setupDOM, teardownDOM } from "../../helpers/dom";
import { makeCarousel } from "../../helpers/carousel-rig";
import { carouselKeylines } from "../../../src/plugins/carousel/keylines-feature";
import type { CarouselPluginConfig } from "../../../src/plugins/carousel/plugin";

beforeAll(() => setupDOM());
afterAll(() => teardownDOM());

type Rig = ReturnType<typeof makeCarousel>;

/** The list's resize observer is created a task after the list. */
const listening = (): Promise<void> => Bun.sleep(1);

/** What shows, as "item:start+size". */
const drawn = (f: Rig): string[] => f.shown().map((s) => `${s.id}:${s.start}+${s.size}`);

/** The layouts a container of 400 gives slides of 240, a gap of 8, on the fourth slide. */
const CASES: { name: string; options: CarouselPluginConfig; shown: string[] }[] = [
  { name: "keylines hero", options: { variant: "hero", features: [carouselKeylines()] }, shown: ["3:0+352", "4:360+40"] },
  { name: "keylines hero-center", options: { variant: "hero-center", features: [carouselKeylines()] }, shown: ["2:0+40", "3:48+304", "4:360+40"] },
  { name: "keylines multi", options: { variant: "multi", features: [carouselKeylines()] }, shown: [] },
  { name: "hero preset", options: { variant: "hero" }, shown: [] },
  { name: "hero-center preset", options: { variant: "hero-center" }, shown: [] },
  { name: "full", options: { variant: "full" }, shown: ["3:0+400"] },
  { name: "free", options: {}, shown: [] },
];

const make = (options: CarouselPluginConfig, container: number): Rig =>
  makeCarousel({ gap: 8, initialIndex: 3, ...options }, { container, size: 240 });

/** On a slide, at a position that is a number, with slides drawn, and at rest. */
function expectSound(f: Rig, index: number): void {
  expect(f.index()).toBe(index);
  expect(Number.isFinite(f.list.getScrollPosition())).toBe(true);
  expect(f.shown().length).toBeGreaterThan(0);
  expect(f.moving()).toBe(false);
}

describe("carousel: hidden, then shown", () => {
  for (const c of CASES) {
    test.serial(`${c.name}: a hide and a show leave it on its slide, as it was drawn`, async () => {
      const f = make(c.options, 400);
      try {
        await listening();
        f.rest();
        const before = drawn(f);
        if (c.shown.length > 0) expect(before).toEqual(c.shown);
        f.resize(0);
        f.rest();
        expect(f.index()).toBe(3);
        expect(Number.isFinite(f.list.getScrollPosition())).toBe(true);
        f.resize(400);
        f.rest();
        expectSound(f, 3);
        expect(drawn(f)).toEqual(before);
        // And it still goes where it is asked, and stops there.
        f.list.next();
        expect(f.rest()).toBeLessThan(600);
        expectSound(f, 4);
      } finally {
        f.destroy();
      }
    });

    test.serial(`${c.name}: created hidden, it is laid out when it is shown`, async () => {
      const shownFirst = make(c.options, 400);
      let expected: string[];
      try {
        await listening();
        shownFirst.rest();
        expected = drawn(shownFirst);
      } finally {
        shownFirst.destroy();
      }
      const f = make(c.options, 0);
      try {
        await listening();
        f.rest();
        expect(f.index()).toBe(3);
        expect(Number.isFinite(f.list.getScrollPosition())).toBe(true);
        f.resize(400);
        f.rest();
        expectSound(f, 3);
        expect(drawn(f)).toEqual(expected);
        f.list.next();
        expect(f.rest()).toBeLessThan(600);
        expectSound(f, 4);
      } finally {
        f.destroy();
      }
    });

    test.serial(`${c.name}: asked for the next slide while hidden, it is on it when shown`, async () => {
      const f = make(c.options, 400);
      try {
        await listening();
        f.rest();
        f.resize(0);
        f.list.next();
        expect(f.rest()).toBeLessThan(600);
        expect(f.index()).toBe(4);
        f.resize(400);
        f.rest();
        expectSound(f, 4);
      } finally {
        f.destroy();
      }
    });
  }
});
