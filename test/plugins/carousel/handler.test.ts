/**
 * vlist — carousel handler
 *
 * The carousel's own engine, through a real list: what the hand, the wheel
 * and the keys do to the strip, and where it lands.
 *
 * Every test is serial: the fixture (test/helpers/carousel-rig) owns
 * `HTMLElement.prototype` geometry, `requestAnimationFrame`,
 * `cancelAnimationFrame`, `performance.now` and, for reduced motion,
 * `window.matchMedia`, which are one per process.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setupDOM, teardownDOM } from "../../helpers/dom";
import { makeCarousel } from "../../helpers/carousel-rig";
import type { CarouselRigItem, CarouselRigSetup } from "../../helpers/carousel-rig";
import type { CarouselPluginConfig } from "../../../src/plugins/carousel/plugin";

beforeAll(() => setupDOM());
afterAll(() => teardownDOM());

/** One slide at a time, 400 long. */
const FULL: CarouselPluginConfig = { variant: "full" };
/** A stop every 100, four slides in view. */
const STRIP: CarouselPluginConfig = { variant: "free", snap: true };
/** Nothing to land on. */
const LOOSE: CarouselPluginConfig = { variant: "free", snap: false };

function withCarousel(options: CarouselPluginConfig, setup: CarouselRigSetup, use: (f: ReturnType<typeof makeCarousel>) => void): void {
  const f = makeCarousel(options, setup);
  try { use(f); } finally { f.destroy(); }
}

describe("carousel handler: what it makes of the viewport", () => {
  test.serial("nothing scrolls natively along the axis, a finger across it pans the page, and the strip can be grabbed", () => withCarousel(FULL, {}, (f) => {
    const style = f.viewport().style;
    expect(style.overflowX).toBe("hidden");
    expect(style.touchAction).toBe("pinch-zoom pan-y");
    expect(style.userSelect).toBe("none");
    expect(f.viewport().scrollLeft).toBe(0);
    expect(f.root().classList.contains("vlist--draggable")).toBe(true);
  }));

  test.serial("put on its first slide, it comes to rest: one idle, and no scrolling class left on it", async () => {
    const f = makeCarousel({ ...FULL, initialIndex: 3 });
    try {
      let idles = 0;
      f.list.on("scroll:idle", () => { idles++; });
      expect(f.index()).toBe(3);
      // The idle is on a real timer (150 ms).
      await Bun.sleep(260);
      expect(idles).toBe(1);
      expect(f.root().classList.contains("vlist--scrolling")).toBe(false);
      expect(f.moving()).toBe(false);
      expect(f.index()).toBe(3);
    } finally {
      f.destroy();
    }
  });

  test.serial("a vertical carousel leaves the horizontal pan to the page", () => withCarousel(FULL, { isX: false }, (f) => {
    expect(f.viewport().style.overflowY).toBe("hidden");
    expect(f.viewport().style.touchAction).toBe("pinch-zoom pan-x");
  }));

  test.serial("destroyed, it gives the viewport back and hears nothing more", () => {
    const f = makeCarousel(FULL);
    const viewport = f.viewport();
    const first = f.slide();
    f.list.destroy();
    try {
      expect(viewport.style.overflowX).toBe("");
      expect(viewport.style.touchAction).toBe("");
      expect(viewport.style.userSelect).toBe("");
      // A press and a wheel after it: no listener is left to take them.
      const down = new PointerEvent("pointerdown", { pointerId: 1, isPrimary: true, bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 300 });
      first.dispatchEvent(down);
      const wheel = new WheelEvent("wheel", { deltaX: 50, bubbles: true, cancelable: true });
      viewport.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
      expect(f.moving()).toBe(false);
    } finally {
      f.destroy();
    }
  });
});

describe("carousel handler: a drag", () => {
  test.serial("the strip follows the mouse, and says it is dragged while it is", () => withCarousel(FULL, {}, (f) => {
    f.pointer("pointerdown", 300);
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
    f.pointer("pointermove", 297);
    expect(f.travelled()).toBe(0);
    const move = f.pointer("pointermove", 250);
    expect(f.travelled()).toBe(50);
    expect(move.defaultPrevented).toBe(true);
    expect(f.root().classList.contains("vlist--dragging")).toBe(true);
    f.pointer("pointermove", 180);
    expect(f.travelled()).toBe(120);
    f.pointer("pointermove", 320);
    expect(f.travelled()).toBe(-20);
    f.wait(300);
    f.pointer("pointerup", 320);
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
  }));

  test.serial("let go at rest under half a slide, it comes back; past half, it goes on to the next", () => withCarousel(FULL, {}, (f) => {
    f.drag(150, { hold: 300 });
    expect(f.travelled()).toBe(150);
    expect(f.rest()).toBeGreaterThan(5);
    expect(f.travelled()).toBe(0);
    expect(f.index()).toBe(0);
    expect(f.changes).toEqual([]);

    f.drag(250, { hold: 300 });
    f.rest();
    expect(f.travelled()).toBe(400);
    expect(f.index()).toBe(1);
    expect(f.changes).toEqual([1]);
  }));

  test.serial("a short flick is a throw to the next slide, and back the other way", () => withCarousel(FULL, {}, (f) => {
    // 60 px in 48 ms: far under half a slide, at 1250 px/s.
    f.drag(60, { steps: 3 });
    f.rest();
    expect(f.travelled()).toBe(400);
    expect(f.changes).toEqual([1]);
    f.drag(-60, { steps: 3 });
    f.rest();
    expect(f.travelled()).toBe(0);
    expect(f.changes).toEqual([1, 0]);
  }));

  test.serial("one slide at a time: the fastest throw goes one slide", () => withCarousel(FULL, {}, (f) => {
    f.drag(350, { steps: 4 });
    f.rest();
    expect(f.travelled()).toBe(400);
  }));

  test.serial("a throw only goes forward and slows on its way to its stop", () => withCarousel(FULL, {}, (f) => {
    f.drag(60, { steps: 3 });
    let before = f.travelled();
    let stepBefore = Infinity;
    while (f.moving()) {
      f.step();
      const moved = f.travelled() - before;
      expect(moved).toBeGreaterThanOrEqual(0);
      expect(moved).toBeLessThanOrEqual(stepBefore + 1e-6);
      stepBefore = moved;
      before = f.travelled();
    }
    expect(before).toBe(400);
  }));

  test.serial("several slides in view: a fast throw goes several stops, a slow release goes to the nearest", () => withCarousel(STRIP, {}, (f) => {
    f.drag(130, { hold: 300 });
    f.rest();
    expect(f.travelled()).toBe(100);
    // 60 px in 48 ms, 1250 px/s, which carries 286 px: two whole stops from the one behind.
    f.drag(60, { steps: 3 });
    f.rest();
    expect(f.travelled()).toBe(300);
    // Faster goes further: 80 px in 48 ms carries 472 px, four whole stops.
    f.drag(80, { steps: 3 });
    f.rest();
    expect(f.travelled()).toBe(700);
  }));

  test.serial("nothing to land on: a slow release stays where the hand left it, a throw coasts on", () => withCarousel(LOOSE, {}, (f) => {
    f.drag(130, { hold: 300 });
    expect(f.rest()).toBe(0);
    expect(f.travelled()).toBe(130);
    f.drag(60, { steps: 3 });
    expect(f.travelled()).toBe(190);
    f.rest();
    // 1250 px/s carries it some 280 px, to no stop in particular.
    expect(f.travelled()).toBeGreaterThan(400);
    expect(f.travelled()).toBeLessThan(500);
    expect(f.travelled() % 100).not.toBe(0);
  }));

  test.serial("a press on a moving strip catches it; let go without a move, it settles on the nearest slide", () => withCarousel(STRIP, {}, (f) => {
    f.drag(120, { steps: 3 });
    f.step(4);
    const caught = f.travelled();
    f.pointer("pointerdown", 300);
    f.step(6);
    expect(f.travelled()).toBe(caught);
    f.wait(200);
    f.pointer("pointerup", 300);
    f.rest();
    expect(f.travelled()).toBe(Math.round(caught / 100) * 100);
  }));

  test.serial("a touch across the axis is the page's: the strip does not move and the move is not taken", () => withCarousel(FULL, {}, (f) => {
    const touch: PointerEventInit = { pointerType: "touch" };
    f.pointer("pointerdown", 300, 100, touch);
    const across = f.pointer("pointermove", 298, 130, touch);
    expect(across.defaultPrevented).toBe(false);
    // The rest of that gesture is not the strip's either.
    f.pointer("pointermove", 200, 200, touch);
    expect(f.travelled()).toBe(0);
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
  }));

  test.serial("a touch along the axis drags the strip", () => withCarousel(FULL, {}, (f) => {
    const touch: PointerEventInit = { pointerType: "touch" };
    f.pointer("pointerdown", 300, 100, touch);
    const along = f.pointer("pointermove", 260, 104, touch);
    expect(along.defaultPrevented).toBe(true);
    expect(f.travelled()).toBe(40);
  }));

  test.serial("a second finger, another button and a Control-click on a Mac are not a drag", () => withCarousel(FULL, {}, (f) => {
    for (const init of [{ isPrimary: false }, { button: 2, buttons: 2 }, { ctrlKey: true }] as PointerEventInit[]) {
      f.pointer("pointerdown", 300, 0, init);
      f.pointer("pointermove", 200, 0, init);
      expect(f.travelled()).toBe(0);
    }
  }));

  test.serial("a release that went unseen ends at the first move without the button", () => withCarousel(FULL, {}, (f) => {
    f.drag(250, { lift: false });
    f.wait(300);
    f.pointer("pointermove", 50, 0, { buttons: 0 });
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
    f.rest();
    expect(f.travelled()).toBe(400);
    // The moves that follow are no drag.
    f.pointer("pointermove", 10);
    expect(f.travelled()).toBe(400);
  }));

  test.serial("a cancelled press lets the strip settle, without a throw", () => withCarousel(FULL, {}, (f) => {
    f.drag(60, { steps: 3, lift: false });
    f.pointer("pointercancel", 240);
    f.rest();
    expect(f.travelled()).toBe(0);
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
  }));

  test.serial("the viewport losing the pointer ends the drag", () => withCarousel(FULL, {}, (f) => {
    f.drag(250, { lift: false });
    f.wait(300);
    f.pointer("lostpointercapture", 0, 0, {}, f.viewport());
    expect(f.root().classList.contains("vlist--dragging")).toBe(false);
    f.rest();
    expect(f.travelled()).toBe(400);
  }));

  test.serial("a field that is typed in keeps its own gesture; a button is dragged like the slide", () => {
    const template = (item: CarouselRigItem): HTMLElement => {
      const root = document.createElement("div");
      root.innerHTML = `<input type="text" class="field"><textarea class="area"></textarea><button class="go">${item.id}</button>`;
      return root;
    };
    withCarousel(FULL, { template }, (f) => {
      for (const selector of [".field", ".area"]) {
        f.pointer("pointerdown", 300, 0, {}, f.slide().querySelector(selector)!);
        f.pointer("pointermove", 200);
        expect(f.travelled()).toBe(0);
      }
      f.pointer("pointerdown", 300, 0, {}, f.slide().querySelector(".go")!);
      f.pointer("pointermove", 200);
      expect(f.travelled()).toBe(100);
    });
  });
});

describe("carousel handler: the click of a press", () => {
  test.serial("a plain click reaches the slide; the click that ends a drag does not", () => withCarousel(FULL, {}, (f) => {
    let clicks = 0;
    const slide = f.slide();
    slide.addEventListener("click", () => { clicks++; });

    f.pointer("pointerdown", 300);
    f.pointer("pointerup", 300);
    expect(f.click(slide).defaultPrevented).toBe(false);
    expect(clicks).toBe(1);

    f.drag(150, { hold: 300 });
    expect(f.click(slide).defaultPrevented).toBe(true);
    expect(clicks).toBe(1);
    // Only that one: the next click is a click.
    f.click(slide);
    expect(clicks).toBe(2);
  }));

  test.serial("a press that stops a moving strip is not a choice of what is under it", () => withCarousel(STRIP, {}, (f) => {
    let clicks = 0;
    const slide = f.slide();
    slide.addEventListener("click", () => { clicks++; });
    f.drag(120, { steps: 3 });
    f.step(3);
    f.pointer("pointerdown", 300);
    f.pointer("pointerup", 300);
    f.click(slide);
    expect(clicks).toBe(0);
  }));

  test.serial("a key's click is its own: it is not swallowed after a drag", () => withCarousel(FULL, {}, (f) => {
    let clicks = 0;
    const slide = f.slide();
    slide.addEventListener("click", () => { clicks++; });
    f.drag(150, { hold: 300 });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    f.click(slide);
    expect(clicks).toBe(1);
  }));
});

describe("carousel handler: the wheel on a carousel that lands", () => {
  test.serial("the smallest turn goes to the next slide on a spring, and is never pulled back", () => withCarousel(FULL, {}, (f) => {
    const event = f.wheel({ deltaX: 4 });
    expect(event.defaultPrevented).toBe(true);
    // The strip does not jump by the delta: it starts on its way.
    expect(f.travelled()).toBe(0);
    let before = 0;
    while (f.moving()) {
      f.step();
      expect(f.travelled()).toBeGreaterThanOrEqual(before);
      expect(f.travelled()).toBeLessThanOrEqual(400);
      before = f.travelled();
    }
    expect(f.travelled()).toBe(400);
    expect(f.changes).toEqual([1]);
  }));

  test.serial("several small steps of one turn are one slide, not one each", () => withCarousel(FULL, {}, (f) => {
    for (let i = 0; i < 8; i++) { f.wheel({ deltaX: 12 }); f.wait(50); f.step(3); }
    f.rest();
    expect(f.travelled()).toBe(400);
  }));

  test.serial("a stray pixel, the last of a momentum, moves nothing", () => withCarousel(FULL, {}, (f) => {
    f.wheel({ deltaX: 1 });
    expect(f.moving()).toBe(false);
    f.wait(200);
    f.wheel({ deltaX: -2 });
    expect(f.moving()).toBe(false);
    expect(f.travelled()).toBe(0);
  }));

  test.serial("a new turn after a silence is a new slide", () => withCarousel(FULL, {}, (f) => {
    f.wheel({ deltaX: 6 });
    f.rest();
    f.wait(200);
    f.wheel({ deltaX: 6 });
    f.rest();
    expect(f.travelled()).toBe(800);
    expect(f.changes).toEqual([1, 2]);
  }));

  test.serial("turned the other way on its way, it goes back to the slide it left", () => withCarousel(FULL, {}, (f) => {
    f.wheel({ deltaX: 20 });
    f.step(5);
    const reached = f.travelled();
    expect(reached).toBeGreaterThan(0);
    f.wait(16);
    f.wheel({ deltaX: -20 });
    f.rest();
    expect(f.travelled()).toBe(0);
    expect(f.changes).toEqual([1, 0]);
  }));

  test.serial("several slides in view: it lands on the stop the turn adds up to", () => withCarousel(STRIP, {}, (f) => {
    f.wheel({ deltaX: 260 });
    f.rest();
    expect(f.travelled()).toBe(300);
    f.wait(200);
    f.wheel({ deltaX: -40 });
    f.rest();
    expect(f.travelled()).toBe(200);
  }));

  test.serial("a fast swipe is carried further than its deltas so far: the landing is chosen while it is fast", () => withCarousel(STRIP, {}, (f) => {
    // 150 px in all, which alone is nearest the second stop.
    for (let i = 0; i < 5; i++) { f.wheel({ deltaX: 30 }); f.wait(16); f.step(); }
    f.rest();
    expect(f.travelled() % 100).toBe(0);
    expect(f.travelled()).toBeGreaterThanOrEqual(300);
  }));

  test.serial("lines and pages count for what they scroll: 16 px a line, the container a page", () => withCarousel(STRIP, {}, (f) => {
    f.wheel({ deltaX: 3, deltaMode: 1 });
    f.rest();
    expect(f.travelled()).toBe(100);
    f.wait(200);
    f.wheel({ deltaX: 1, deltaMode: 2 });
    f.rest();
    expect(f.travelled()).toBe(500);
  }));

  test.serial("with Control it zooms the page: the carousel leaves it", () => withCarousel(FULL, {}, (f) => {
    const event = f.wheel({ deltaX: 50, ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(f.moving()).toBe(false);
  }));

  test.serial("it does nothing while the strip is held", () => withCarousel(FULL, {}, (f) => {
    f.drag(50, { lift: false });
    f.wheel({ deltaX: 50 });
    expect(f.travelled()).toBe(50);
    expect(f.moving()).toBe(false);
  }));

  test.serial("under reduced motion the slide is there at once", () => withCarousel(FULL, { reduced: true }, (f) => {
    f.wheel({ deltaX: 6 });
    expect(f.travelled()).toBe(400);
    expect(f.moving()).toBe(false);
  }));
});

describe("carousel handler: the wheel across the axis", () => {
  test.serial("a vertical wheel over a horizontal carousel scrolls the page, not the carousel", () => withCarousel(FULL, {}, (f) => {
    const event = f.wheel({ deltaY: 100 });
    expect(event.defaultPrevented).toBe(false);
    expect(f.moving()).toBe(false);
    expect(f.travelled()).toBe(0);
    // A swipe that is mostly vertical is the page's too.
    expect(f.wheel({ deltaY: 100, deltaX: 30 }).defaultPrevented).toBe(false);
    expect(f.moving()).toBe(false);
  }));

  test.serial("with the wheel option it turns the carousel", () => withCarousel({ ...FULL, wheel: true }, {}, (f) => {
    const event = f.wheel({ deltaY: 100 });
    expect(event.defaultPrevented).toBe(true);
    f.rest();
    expect(f.travelled()).toBe(400);
    f.wait(200);
    f.wheel({ deltaY: -100 });
    f.rest();
    expect(f.travelled()).toBe(0);
  }));

  test.serial("with or without it, a wheel along the axis turns the carousel", () => {
    for (const wheel of [false, true]) withCarousel({ ...FULL, wheel }, {}, (f) => {
      f.wheel({ deltaX: 100, deltaY: 20 });
      f.rest();
      expect(f.travelled()).toBe(400);
    });
    withCarousel(FULL, { isX: false }, (f) => {
      expect(f.wheel({ deltaY: 100 }).defaultPrevented).toBe(true);
      f.rest();
      expect(f.travelled()).toBe(400);
    });
  });

  test.serial("a horizontal wheel over a vertical carousel is the page's, whatever the option", () => {
    for (const wheel of [false, true]) withCarousel({ ...FULL, wheel }, { isX: false }, (f) => {
      const event = f.wheel({ deltaX: 100 });
      expect(event.defaultPrevented).toBe(false);
      expect(f.moving()).toBe(false);
      expect(f.travelled()).toBe(0);
    });
  });

  test.serial("the option does not change a strip with nothing to land on: only its own axis moves it", () => {
    withCarousel(LOOSE, {}, (f) => {
      expect(f.wheel({ deltaY: 100 }).defaultPrevented).toBe(false);
      expect(f.travelled()).toBe(0);
    });
    withCarousel({ ...LOOSE, wheel: true }, {}, (f) => {
      expect(f.wheel({ deltaY: 100 }).defaultPrevented).toBe(true);
      expect(f.travelled()).toBe(100);
    });
  });
});

describe("carousel handler: the wheel on a strip with nothing to land on", () => {
  test.serial("pixels move it by as much, at once, and it stays there", () => withCarousel(LOOSE, {}, (f) => {
    f.wheel({ deltaX: 30 });
    expect(f.travelled()).toBe(30);
    f.wheel({ deltaX: -12 });
    expect(f.travelled()).toBe(18);
    expect(f.moving()).toBe(false);
  }));

  test.serial("a line goes a step of 40 on the spring, and further lines add up while it moves", () => withCarousel(LOOSE, {}, (f) => {
    f.wheel({ deltaX: 3, deltaMode: 1 });
    expect(f.travelled()).toBe(0);
    f.step(3);
    f.wheel({ deltaX: 3, deltaMode: 1 });
    f.rest();
    expect(f.travelled()).toBe(80);
  }));
});

describe("carousel handler: next(), prev() and the keys", () => {
  test.serial("without a duration they ride the spring: on their way after 64 ms, there within a second, never past", () => withCarousel(FULL, {}, (f) => {
    f.list.next();
    f.step(4);
    expect(f.travelled()).toBeGreaterThan(0);
    expect(f.travelled()).toBeLessThan(400);
    let before = f.travelled();
    let frames = 4;
    while (f.moving()) {
      f.step();
      frames++;
      expect(f.travelled()).toBeGreaterThanOrEqual(before);
      expect(f.travelled()).toBeLessThanOrEqual(400);
      before = f.travelled();
    }
    expect(f.travelled()).toBe(400);
    expect(frames).toBeLessThan(60);
    expect(f.index()).toBe(1);
  }));

  test.serial("pressed again on its way, the spring goes on to the slide after: no stop between", () => withCarousel(FULL, {}, (f) => {
    f.list.next();
    f.step(6);
    const before = f.travelled();
    f.list.next();
    // At the speed it had: the frame after the call moves it on.
    f.step();
    expect(f.travelled()).toBeGreaterThan(before + 10);
    f.list.next();
    f.rest();
    expect(f.travelled()).toBe(1200);
    expect(f.index()).toBe(3);
  }));

  test.serial("with a duration they take that long", () => withCarousel({ ...FULL, snapDuration: 64 }, {}, (f) => {
    f.list.next();
    f.step(3);
    expect(f.travelled()).toBeLessThan(400);
    f.step(2);
    expect(f.travelled()).toBe(400);
    expect(f.moving()).toBe(false);
  }));

  test.serial("a drag takes the strip from a spring on its way", () => withCarousel(FULL, {}, (f) => {
    f.list.next();
    f.step(4);
    const at = f.travelled();
    f.pointer("pointerdown", 300);
    f.step(4);
    expect(f.travelled()).toBe(at);
  }));
});
