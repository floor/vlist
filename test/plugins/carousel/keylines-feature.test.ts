/**
 * vlist — carousel keylines feature, and a click on a slide
 *
 * `carouselKeylines()` on a real list: the Material 3 layouts as drawn, how
 * they follow a drag, a throw, a resize and reduced motion, and what stays
 * the plugin's own when the feature is not asked for. Then the click that
 * brings a slide forward, which is easiest to see where more than one shows.
 *
 * Every test is serial: the fixture (test/helpers/carousel-rig) owns
 * `HTMLElement.prototype` geometry, `requestAnimationFrame`,
 * `cancelAnimationFrame`, `performance.now`, `ResizeObserver` and, for reduced
 * motion, `window.matchMedia`, which are one per process.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setupDOM, teardownDOM } from "../../helpers/dom";
import { makeCarousel } from "../../helpers/carousel-rig";
import type { CarouselRigItem, CarouselRigSetup } from "../../helpers/carousel-rig";
import { carouselKeylines } from "../../../src/plugins/carousel/keylines-feature";
import type { CarouselPluginConfig } from "../../../src/plugins/carousel/plugin";

beforeAll(() => setupDOM());
afterAll(() => teardownDOM());

type Rig = ReturnType<typeof makeCarousel>;

/** A container of 438 with slides of 240 and a gap of 8: Material's own example sizes. */
function withKeylines(
  variant: string,
  use: (f: Rig) => void,
  options: CarouselPluginConfig = {},
  setup: CarouselRigSetup = {},
): void {
  const f = makeCarousel(
    { variant: variant as never, gap: 8, features: [carouselKeylines()], ...options },
    { container: 438, size: 240, ...setup },
  );
  try { use(f); } finally { f.destroy(); }
}

/** What shows, as "item:start+size". */
const drawn = (f: Rig): string[] => f.shown().map((s) => `${s.id}:${s.start}+${s.size}`);

/** The slides in view are a gap apart, and reach both ends of the container. */
function expectFilled(f: Rig, container: number, gap: number): void {
  const shown = f.shown();
  expect(shown.length).toBeGreaterThan(0);
  expect(shown[0]!.start).toBeLessThanOrEqual(gap + 1);
  const last = shown[shown.length - 1]!;
  expect(last.start + last.size).toBeGreaterThanOrEqual(container - gap - 1);
  for (let i = 1; i < shown.length; i++) {
    const between = shown[i]!.start - (shown[i - 1]!.start + shown[i - 1]!.size);
    expect(Math.abs(between - gap)).toBeLessThanOrEqual(1);
  }
}

describe("carouselKeylines(): the layouts as drawn", () => {
  test.serial("hero: a large slide and a small one", () => withKeylines("hero", (f) => {
    expect(drawn(f)).toEqual(["0:0+390", "1:398+40"]);
  }, {}, { pitch: 398 }));

  test.serial("hero-center: the slide the carousel is on, between two small ones", () => withKeylines("hero-center", (f) => {
    expect(drawn(f)).toEqual(["9:0+40", "0:48+342", "1:398+40"]);
    expect(f.index()).toBe(0);
  }, {}, { pitch: 350 }));

  test.serial("multi: a large, a medium and a small slide, the large one the size the list gives a slide", () => withKeylines("multi", (f) => {
    expect(drawn(f)).toEqual(["0:0+240", "1:248+142", "2:398+40"]);
  }, {}, { pitch: 248 }));

  test.serial("vertical: the same along the other axis", () => withKeylines("hero", (f) => {
    expect(drawn(f)).toEqual(["0:0+390", "1:398+40"]);
    const first = [...f.host.querySelectorAll<HTMLElement>("[data-index]")].find((el) => el.textContent === "0")!;
    expect(first.style.height).toBe("390px");
    expect(first.style.transform).toContain("translateY");
  }, {}, { isX: false, pitch: 398 }));

  test.serial("uncontained: every slide keeps the size the list gives it, a gap apart", () => withKeylines("uncontained", (f) => {
    expect(drawn(f)).toEqual(["0:0+240", "1:248+240"]);
    f.drag(100, { lift: false });
    expect(drawn(f)).toEqual(["0:-100+240", "1:148+240", "2:396+240"]);
  }, {}, { pitch: 248 }));

  test.serial("peek sets the width of the small slide: the large one takes the rest", () => withKeylines("hero", (f) => {
    expect(drawn(f)).toEqual(["0:0+366", "1:374+64"]);
  }, { peek: 64 }, { pitch: 374 }));

  test.serial("the slides say what they are: the large one's text shows, the small one's does not", () => withKeylines("hero", (f) => {
    const [large, small] = [...f.host.querySelectorAll<HTMLElement>("[data-index]")]
      .filter((el) => el.style.display !== "none")
      .sort((a, b) => Number(a.textContent) - Number(b.textContent));
    expect(large!.style.getPropertyValue("--vlist-carousel-role")).toBe("large");
    expect(large!.style.getPropertyValue("--vlist-carousel-role-weight")).toBe("1.000");
    expect(large!.style.getPropertyValue("--vlist-carousel-focal-width")).toBe("390px");
    expect(small!.style.getPropertyValue("--vlist-carousel-role")).toBe("small");
    expect(Number(small!.style.getPropertyValue("--vlist-carousel-role-weight"))).toBeLessThan(0.2);
    expect(small!.style.getPropertyValue("--vlist-carousel-width")).toBe("40px");
  }, {}, { pitch: 398 }));
});

describe("carouselKeylines(): what it leaves alone", () => {
  test.serial("without the feature the names keep their slot presets", () => {
    const f = makeCarousel({ variant: "hero", gap: 8 }, { container: 438, size: 240 });
    try {
      const sizes = f.shown().map((s) => s.size);
      expect(sizes.length).toBe(2);
      // The preset's peek is a share of the container, not Material's 40 to 56.
      expect(sizes[1]!).toBeGreaterThan(56);
    } finally {
      f.destroy();
    }
  });

  test.serial("full and free are the plugin's own with it too", () => {
    withKeylines("full", (f) => {
      expect(drawn(f)).toEqual(["0:0+438"]);
    }, {}, { pitch: 446 });
    const plain = makeCarousel({ variant: "free", gap: 8, snap: false }, { container: 438, size: 240 });
    let own: string[];
    try { own = drawn(plain); } finally { plain.destroy(); }
    withKeylines("free", (f) => {
      expect(drawn(f)).toEqual(own);
      expect(own.length).toBe(2);
    }, { snap: false });
  });
});

describe("carouselKeylines(): on the move", () => {
  test.serial("under a drag the slides change size together and keep filling the container", () => {
    for (const [variant, pitch] of [["hero", 398], ["hero-center", 350], ["multi", 248]] as const) {
      withKeylines(variant, (f) => {
        f.pointer("pointerdown", 300);
        for (let along = 290; along >= 60; along -= 23) {
          f.pointer("pointermove", along);
          expectFilled(f, 438, 8);
        }
      }, {}, { pitch });
    }
  });

  test.serial("a pitch on, the same layout shows, a slide further", () => withKeylines("hero", (f) => {
    f.list.next();
    f.rest();
    expect(f.travelled()).toBe(398);
    expect(drawn(f)).toEqual(["1:0+390", "2:398+40"]);
    expect(f.index()).toBe(1);
    f.list.prev();
    f.list.prev();
    f.rest();
    expect(drawn(f)).toEqual(["9:0+390", "0:398+40"]);
  }, {}, { pitch: 398 }));

  test.serial("hero: one large slide, so the fastest throw goes one slide", () => withKeylines("hero", (f) => {
    f.drag(300, { steps: 4 });
    f.rest();
    expect(f.travelled()).toBe(398);
  }, {}, { pitch: 398 }));

  test.serial("multi: several slides in view, so a fast throw goes several", () => withKeylines("multi", (f) => {
    // 120 px in 48 ms, 2500 px/s, carries 954 px: three whole stops of 248.
    f.drag(120, { steps: 3 });
    f.rest();
    expect(f.travelled()).toBe(744);
    expect(drawn(f)).toEqual(["3:0+240", "4:248+142", "5:398+40"]);
  }, {}, { pitch: 248 }));

  test.serial("the wheel lands on a slide of the layout", () => withKeylines("multi", (f) => {
    f.wheel({ deltaX: 20 });
    f.rest();
    expect(drawn(f)).toEqual(["1:0+240", "2:248+142", "3:398+40"]);
  }, {}, { pitch: 248 }));
});

describe("carouselKeylines(): a new size, and reduced motion", () => {
  /** The list starts listening for its size a turn after it is made. */
  const listening = (): Promise<void> => Bun.sleep(1);
  const hero = (): Rig => makeCarousel({ variant: "hero", gap: 8, features: [carouselKeylines()] }, { container: 438, size: 240, pitch: 398 });

  test.serial("a resize lays the slides out again for the container, on the same slide", async () => {
    const f = hero();
    try {
      await listening();
      f.list.next();
      f.list.next();
      f.rest();
      expect(f.index()).toBe(2);
      f.resize(600);
      expect(f.index()).toBe(2);
      const shown = f.shown();
      expect(shown[0]!.id).toBe(2);
      expect(shown[0]!.start).toBe(0);
      const last = shown[shown.length - 1]!;
      expect(last.start + last.size).toBe(600);
      expect(shown[0]!.size).toBeGreaterThan(500);
      // And back.
      f.resize(438);
      expect(drawn(f)).toEqual(["2:0+390", "3:398+40"]);
      expect(f.index()).toBe(2);
    } finally {
      f.destroy();
    }
  });

  test.serial("a resize during a throw: it lands on the slide it was going to, in the new layout", async () => {
    const f = hero();
    try {
      await listening();
      f.drag(60, { steps: 3 });
      f.step(3);
      f.resize(600);
      f.rest();
      expect(f.index()).toBe(1);
      const shown = f.shown();
      expect(shown[0]!.id).toBe(1);
      expect(shown[0]!.start).toBe(0);
      const last = shown[shown.length - 1]!;
      expect(last.start + last.size).toBe(600);
    } finally {
      f.destroy();
    }
  });

  test.serial("a full carousel's slide takes the container's new size, on the same slide", async () => {
    const f = makeCarousel({ variant: "full", gap: 8 }, { container: 438, size: 240 });
    try {
      await listening();
      f.list.next();
      f.rest();
      f.resize(600);
      expect(drawn(f)).toEqual(["1:0+600"]);
      expect(f.index()).toBe(1);
      f.list.next();
      f.rest();
      expect(drawn(f)).toEqual(["2:0+600"]);
    } finally {
      f.destroy();
    }
  });

  test.serial("under reduced motion every slide is one size and nothing grows or shrinks", () => {
    withKeylines("hero", (f) => {
      expect(drawn(f)).toEqual(["0:0+438"]);
      f.list.next();
      expect(f.moving()).toBe(false);
      expect(drawn(f)).toEqual(["1:0+438"]);
    }, {}, { reduced: true, pitch: 446 });
    withKeylines("multi", (f) => {
      const sizes = f.shown().map((s) => s.size);
      expect(sizes[0]).toBe(240);
      // The second is cut by the container, not made smaller to fit it.
      expect(f.shown()[1]!.start).toBe(248);
    }, {}, { reduced: true, pitch: 248 });
  });
});

describe("carousel: a click on a slide brings it forward", () => {
  const slideOf = (f: Rig, id: number): HTMLElement =>
    [...f.host.querySelectorAll<HTMLElement>("[data-index]")].find((el) => el.style.display !== "none" && el.textContent === String(id))!;

  test.serial("hero: a click on the small slide makes it the large one", () => withKeylines("hero", (f) => {
    f.click(slideOf(f, 1));
    expect(f.changes).toEqual([1]);
    f.rest();
    expect(drawn(f)).toEqual(["1:0+390", "2:398+40"]);
    expect(f.index()).toBe(1);
  }, {}, { pitch: 398 }));

  test.serial("hero-center: either small slide, the one before as well as the one after", () => withKeylines("hero-center", (f) => {
    f.click(slideOf(f, 9));
    f.rest();
    expect(f.index()).toBe(9);
    expect(f.travelled()).toBe(-350);
    f.click(slideOf(f, 0));
    f.rest();
    expect(f.index()).toBe(0);
    expect(drawn(f)).toEqual(["9:0+40", "0:48+342", "1:398+40"]);
  }, {}, { pitch: 350 }));

  test.serial("multi: the slide clicked, however far along", () => withKeylines("multi", (f) => {
    f.click(slideOf(f, 2));
    f.rest();
    expect(f.index()).toBe(2);
    expect(f.travelled()).toBe(496);
  }, {}, { pitch: 248 }));

  test.serial("a click inside a slide counts as one on it", () => {
    const template = (item: CarouselRigItem): HTMLElement => {
      const root = document.createElement("div");
      root.innerHTML = `<span class="label">${item.id}</span>`;
      return root;
    };
    withKeylines("hero", (f) => {
      f.click(slideOf(f, 1).querySelector(".label")!);
      f.rest();
      expect(f.index()).toBe(1);
    }, {}, { pitch: 398, template });
  });

  test.serial("the slide the carousel is on stays put, and the click is the slide's", () => withKeylines("hero", (f) => {
    let clicks = 0;
    slideOf(f, 0).addEventListener("click", () => { clicks++; });
    const event = f.click(slideOf(f, 0));
    expect(event.defaultPrevented).toBe(false);
    expect(clicks).toBe(1);
    expect(f.moving()).toBe(false);
    expect(f.changes).toEqual([]);
  }, {}, { pitch: 398 }));

  test.serial("the click that ends a drag brings nothing forward", () => withKeylines("hero", (f) => {
    f.drag(40, { hold: 300 });
    f.rest();
    expect(f.index()).toBe(0);
    f.click(slideOf(f, 1));
    expect(f.moving()).toBe(false);
    expect(f.index()).toBe(0);
  }, {}, { pitch: 398 }));

  /** A click as a hand makes it: a press, a release 40 ms later, and the click. */
  const tap = (f: Rig, el: HTMLElement): MouseEvent => {
    f.pointer("pointerdown", 300, 0, {}, el);
    f.wait(40);
    f.pointer("pointerup", 300, 0);
    return f.click(el);
  };

  for (const variant of ["hero", "multi"]) {
    test.serial(`${variant}: clicks in a row, each on a slide further on, end on the last one clicked`, () => withKeylines(variant, (f) => {
      tap(f, slideOf(f, 1));
      for (const id of [2, 3]) {
        // 120 ms on: the strip is on its way.
        f.step(7);
        f.wait(120);
        expect(f.moving()).toBe(true);
        const before = f.travelled();
        const click = tap(f, slideOf(f, id));
        // The click is the slide's, and the press did not stop the strip or send it back.
        expect(click.defaultPrevented).toBe(false);
        expect(f.moving()).toBe(true);
        f.step();
        expect(f.travelled()).toBeGreaterThan(before);
      }
      f.rest();
      expect(f.index()).toBe(3);
      expect(f.changes).toEqual([1, 2, 3]);
      expect(f.shown()[0]!.id).toBe(3);
    }, {}, { pitch: variant === "hero" ? 398 : 248 }));
  }

  test.serial("a press held on a strip on its way to a clicked slide stops it", async () => {
    const f = makeCarousel({ variant: "hero", gap: 8, features: [carouselKeylines()] }, { container: 438, size: 240, pitch: 398 });
    try {
      tap(f, slideOf(f, 1));
      f.step(5);
      f.pointer("pointerdown", 300, 0, {}, slideOf(f, 1));
      // Held, on a real timer (180 ms): not a click any more.
      await Bun.sleep(240);
      const at = f.travelled();
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(398);
      f.step(3);
      expect(f.travelled()).toBe(at);
      // Let go, it settles on the nearest slide, and its click chooses nothing.
      f.wait(300);
      f.pointer("pointerup", 300, 0);
      expect(f.click(slideOf(f, 1)).defaultPrevented).toBe(true);
      f.rest();
      expect(f.travelled() % 398).toBe(0);
    } finally {
      f.destroy();
    }
  });

  test.serial("a drag that starts on a strip on its way to a clicked slide takes it from where it is", () => withKeylines("hero", (f) => {
    tap(f, slideOf(f, 1));
    f.step(5);
    const at = f.travelled();
    f.pointer("pointerdown", 300, 0, {}, slideOf(f, 1));
    f.wait(16);
    // Under the slop: still a click in the making, and the strip goes on.
    f.pointer("pointermove", 297, 0);
    f.step();
    const on = f.travelled();
    expect(on).toBeGreaterThan(at);
    f.wait(16);
    f.pointer("pointermove", 280, 0);
    f.wait(16);
    f.pointer("pointermove", 260, 0);
    // The hand has it: it follows the hand, and no frame moves it.
    const held = f.travelled();
    f.step(3);
    expect(f.travelled()).toBe(held);
    expect(f.root().classList.contains("vlist--dragging")).toBe(true);
    f.wait(300);
    f.pointer("pointerup", 260, 0);
    expect(f.click(slideOf(f, 1)).defaultPrevented).toBe(true);
  }, {}, { pitch: 398 }));

  test.serial("a press on its way to a clicked slide that the page takes away leaves the strip going", () => withKeylines("hero", (f) => {
    tap(f, slideOf(f, 1));
    f.step(5);
    f.pointer("pointerdown", 300, 0, { pointerType: "touch" }, slideOf(f, 1));
    f.wait(16);
    f.pointer("pointercancel", 300, 0, { pointerType: "touch" });
    expect(f.moving()).toBe(true);
    f.rest();
    expect(f.index()).toBe(1);
    expect(f.travelled()).toBe(398);
  }, {}, { pitch: 398 }));

  test.serial("after a click, a wheel's landing is still caught at once by a press", () => withKeylines("multi", (f) => {
    tap(f, slideOf(f, 1));
    f.rest();
    f.wheel({ deltaX: 60 });
    f.step(3);
    expect(f.moving()).toBe(true);
    f.pointer("pointerdown", 300, 0);
    expect(f.moving()).toBe(false);
    const at = f.travelled();
    f.step(3);
    expect(f.travelled()).toBe(at);
  }, {}, { pitch: 248 }));

  test.serial("after a click, a throw is still caught at once by a press", () => withKeylines("multi", (f) => {
    tap(f, slideOf(f, 1));
    f.rest();
    f.drag(120, { steps: 3 });
    f.step(2);
    expect(f.moving()).toBe(true);
    f.pointer("pointerdown", 300, 0);
    expect(f.moving()).toBe(false);
    const at = f.travelled();
    f.step(3);
    expect(f.travelled()).toBe(at);
  }, {}, { pitch: 248 }));

  test.serial("a strip with nothing to land on stays where it is", () => {
    const f = makeCarousel({ variant: "free", snap: false });
    try {
      f.click(slideOf(f, 2));
      expect(f.moving()).toBe(false);
      expect(f.travelled()).toBe(0);
      expect(f.changes).toEqual([]);
    } finally {
      f.destroy();
    }
  });

  test.serial("without the keylines too: a slot preset's peek comes forward", () => {
    const f = makeCarousel({ variant: "hero", peek: "20%" }, { pitch: 320 });
    try {
      f.click(slideOf(f, 1));
      f.rest();
      expect(f.index()).toBe(1);
      expect(f.travelled()).toBe(320);
    } finally {
      f.destroy();
    }
  });
});
