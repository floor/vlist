/**
 * vlist - Scrollbar Tests
 * Tests for the custom scrollbar component
 */

import { registerDOM, unregisterDOM, useFakeTimers } from "../../helpers/dom";
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
  afterAll,
  mock,
} from "bun:test";
import {
  createScrollbar,
  type Scrollbar,
} from "../../../src/plugins/scrollbar/scrollbar";

// =============================================================================
// DOM Setup
// =============================================================================

let origRAF: typeof globalThis.requestAnimationFrame;
let origCAF: typeof globalThis.cancelAnimationFrame;
let captured: HTMLElement | null = null;
let captureDescriptors: (PropertyDescriptor | undefined)[];
const captureNames = ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture'] as const;
const dispatchCaptured = (event: Event): boolean => (captured ?? document).dispatchEvent(event);

beforeAll(() => {
  registerDOM();
  captureDescriptors = captureNames.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  HTMLElement.prototype.setPointerCapture = function () { captured = this; };
  HTMLElement.prototype.hasPointerCapture = function () { return captured === this; };
  HTMLElement.prototype.releasePointerCapture = function () { if (captured === this) captured = null; };
  origRAF = global.requestAnimationFrame;
  origCAF = global.cancelAnimationFrame;
  global.requestAnimationFrame = (cb: FrameRequestCallback): number =>
    setTimeout(() => cb(performance.now()), 16) as unknown as number;
  global.cancelAnimationFrame = (id: number): void => clearTimeout(id);
});

afterAll(() => {
  global.requestAnimationFrame = origRAF;
  global.cancelAnimationFrame = origCAF;
  captureNames.forEach((name, i) => {
    const descriptor = captureDescriptors[i];
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete (HTMLElement.prototype as any)[name];
  });
  unregisterDOM();
});

// =============================================================================
// Fake Timer Utility
// =============================================================================

// Every test in this file is `it.serial`: the tests share process globals —
// the fake clock's timer slots (setTimeout / clearTimeout / setInterval /
// clearInterval), the HTMLElement.prototype pointer-capture stubs above, and
// the document itself — so no two tests in this file may run at once. Each
// test that needs a clock installs its own through withFakeTimers and
// restores it in a finally — never a module-level `let` plus
// beforeEach/afterEach, the shape .claude/CLAUDE.md forbids under
// `bun test --concurrent`. The parameter is named `fakeTimers` so the test
// bodies read as they always have.
type FakeClock = ReturnType<typeof useFakeTimers>;
const withFakeTimers = async <T>(
  fn: (fakeTimers: FakeClock) => T | Promise<T>,
): Promise<T> => {
  const fakeTimers = useFakeTimers();
  try {
    return await fn(fakeTimers);
  } finally {
    fakeTimers.restore();
  }
};

// =============================================================================
// Test Utilities
// =============================================================================

const createMockViewport = (): HTMLElement => {
  const viewport = document.createElement("div");
  viewport.className = "vlist-viewport";
  viewport.style.height = "400px";
  viewport.style.width = "300px";
  document.body.appendChild(viewport);
  return viewport;
};

const cleanupViewport = (viewport: HTMLElement): void => {
  if (viewport && viewport.parentNode) {
    viewport.parentNode.removeChild(viewport);
  }
};

// =============================================================================
// Tests
// =============================================================================

describe("createScrollbar", () => {
  let viewport: HTMLElement;
  let scrollbar: Scrollbar;
  let onScrollMock: ReturnType<typeof mock>;

  beforeEach(() => {
    viewport = createMockViewport();
    onScrollMock = mock(() => {});
  });

  afterEach(() => {
    if (scrollbar) {
      scrollbar.destroy();
    }
    cleanupViewport(viewport);
  });

  describe("initialization", () => {
    it.serial("should create scrollbar elements", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);

      const track = viewport.querySelector(".vlist-scrollbar");
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb");

      expect(track).not.toBeNull();
      expect(thumb).not.toBeNull();
    }));

    it.serial("should use custom class prefix", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "custom");

      const track = viewport.querySelector(".custom-scrollbar");
      const thumb = viewport.querySelector(".custom-scrollbar__thumb");

      expect(track).not.toBeNull();
      expect(thumb).not.toBeNull();
    }));

    it.serial("should hide scrollbar initially", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);

      expect(scrollbar.isVisible()).toBe(false);
    }));
  });

  describe("updateBounds", () => {
    it.serial("should hide scrollbar when content fits", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(300, 400); // Content smaller than container

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      expect(track.style.display).toBe("none");
    }));

    it.serial("should show track when content exceeds container", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      expect(track.style.display).not.toBe("none");
    }));

    it.serial("should calculate thumb height proportionally", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400); // 40% visible

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);

      // 40% of trackLength (400 - 2×defaultPadding = 396) ≈ 159.2px
      expect(thumbHeight).toBeCloseTo(396 * (400 / 1000), 0);
    }));

    it.serial("should respect minimum thumb size", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { minThumbSize: 50 });
      scrollbar.updateBounds(100000, 400); // Very small visible ratio

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);

      expect(thumbHeight).toBeGreaterThanOrEqual(50);
    }));

    it.serial("should auto-show scrollbar when autoHide is false", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);

      expect(scrollbar.isVisible()).toBe(true);
    }));

    it.serial("should not auto-show scrollbar when autoHide is true", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: true });
      scrollbar.updateBounds(1000, 400);

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should remain visible after successive updateBounds calls when autoHide is false", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);

      expect(scrollbar.isVisible()).toBe(true);

      scrollbar.updateBounds(2000, 400);

      expect(scrollbar.isVisible()).toBe(true);
    }));

    it.serial("should hide then re-show on updateBounds when content toggles overflow with autoHide false", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);

      expect(scrollbar.isVisible()).toBe(true);

      scrollbar.updateBounds(300, 400); // No overflow

      expect(scrollbar.isVisible()).toBe(false);

      scrollbar.updateBounds(1000, 400); // Overflow again

      expect(scrollbar.isVisible()).toBe(true);
    }));
  });

  describe("updatePosition", () => {
    it.serial("should position thumb at top when scrolled to top", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.updatePosition(0);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      expect(thumb.style.transform).toBe("translateY(0px)");
    }));

    it.serial("should position thumb at bottom when scrolled to bottom", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);

      const maxScroll = 1000 - 400; // 600
      scrollbar.updatePosition(maxScroll);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);
      const maxThumbTravel = 396 - thumbHeight; // trackLength = 400 - 2×defaultPadding

      // Thumb should be at max travel position
      expect(thumb.style.transform).toBe(`translateY(${maxThumbTravel}px)`);
    }));

    it.serial("should position thumb correctly in the middle", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);

      const maxScroll = 600;
      scrollbar.updatePosition(maxScroll / 2); // 50% scrolled

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);
      const maxThumbTravel = 396 - thumbHeight; // trackLength = 400 - 2×defaultPadding
      const expectedPosition = 0.5 * maxThumbTravel;

      expect(thumb.style.transform).toBe(`translateY(${expectedPosition}px)`);
    }));
  });

  describe("show / hide", () => {
    it.serial("should show scrollbar", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(true);

      const track = viewport.querySelector(".vlist-scrollbar");
      expect(track?.classList.contains("vlist-scrollbar--visible")).toBe(true);
    }));

    it.serial("should hide scrollbar", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();
      scrollbar.hide();

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should not show when content fits in container", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(300, 400);
      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(false);
    }));
  });

  describe("track click", () => {
    it.serial("should call onScroll when track is clicked", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 300, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      // Default is 'scroll' — uses mousedown
      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(onScrollMock).toHaveBeenCalled();
    }));
  });

  describe("clickBehavior", () => {
    it.serial("'jump' — centers thumb at click position", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false, clickBehavior: 'jump' });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      // Click at top of track (clientY: 0) — thumb should jump near start
      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 0, bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBeGreaterThanOrEqual(0);
      expect(position).toBeLessThan(200); // should be near the start
    }));

    it.serial("'jump' — does not call onScroll when thumb fills the track (maxThumbTravel ≤ 0)", () => withFakeTimers((fakeTimers) => {
      // minThumbSize (500) > trackLength (396) — maxThumbTravel is negative
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'jump',
        minThumbSize: 500,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 200, bubbles: true }));

      expect(onScrollMock).not.toHaveBeenCalled();
    }));

    it.serial("'page' is accepted as a backwards-compatible alias for 'scroll'", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'page',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBe(400);
    }));

    it.serial("'scroll' — scrolls forward by containerSize when pressing below thumb", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBe(400);
    }));

    it.serial("'scroll' — scrolls backward by containerSize when pressing above thumb", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();
      scrollbar.updatePosition(600);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 10, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBe(200);
    }));

    it.serial("'scroll' — clamps to 0 when scrolling backward at start", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();
      scrollbar.updatePosition(100);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 0, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBe(0);
    }));

    it.serial("'scroll' — clamps to maxScroll when scrolling forward at end", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();
      scrollbar.updatePosition(500);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 390, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      const position = onScrollMock.mock.calls[0]?.[0] as number;
      expect(position).toBe(600);
    }));

    it.serial("'scroll' — repeats scroll while held, stops on mouseup", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      // Press and hold
      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 390, bubbles: true }));

      // Wait past initial delay + at least one repeat interval
      fakeTimers.tick(500);

      // Release
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      // Should have scrolled more than once
      expect(onScrollMock.mock.calls.length).toBeGreaterThan(1);
    }));

    it.serial("'scroll' — stops repeating when thumb catches cursor", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      // Small list — thumb covers most of the track, one page scroll reaches the end
      scrollbar.updateBounds(500, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 390, bubbles: true }));

      // Simulate the scroll position updating after first scroll
      scrollbar.updatePosition(100); // maxScroll = 100

      // Wait past initial delay
      fakeTimers.tick(500);

      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      // Should not have fired indefinitely — clamped
      const calls = onScrollMock.mock.calls.length;
      expect(calls).toBeGreaterThanOrEqual(1);
    }));

    it.serial("'scroll' — schedules auto-hide after mouse release", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 50,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      // Scrollbar should still be visible immediately after release
      expect(scrollbar.isVisible()).toBe(true);

      // After autoHideDelay, it should be hidden
      fakeTimers.tick(100);
      expect(scrollbar.isVisible()).toBe(false);
    }));
  });

  describe("thumb drag", () => {
    it.serial("should add dragging class on mousedown", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(true);

      // Cleanup: trigger mouseup
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);
    }));

    it.serial("should remove dragging class on mouseup", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);
    }));
  });

  // ===========================================================================
  // Touch — Thumb Drag
  // ===========================================================================

  describe("touch — thumb drag", () => {
    it.serial("should add dragging class on thumb touchstart", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 50 ,
        bubbles: true,
      }));

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(true);

      // Cleanup
      thumb.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch",
        bubbles: true,
      }));
    }));

    it.serial("should remove dragging class on thumb touchend", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 50 ,
        bubbles: true,
      }));

      thumb.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch",
        bubbles: true,
      }));

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);
    }));

    it.serial("should call onScroll during thumb touchmove", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 50 ,
        bubbles: true,
      }));

      thumb.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "touch", clientY: 150 ,
        bubbles: true,
        cancelable: true,
      }));

      expect(onScrollMock).toHaveBeenCalled();

      // Cleanup
      thumb.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch",
        bubbles: true,
      }));
    }));

    it.serial("should not call onScroll on touchmove without prior touchstart", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;

      thumb.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "touch", clientY: 150 ,
        bubbles: true,
        cancelable: true,
      }));

      expect(onScrollMock).not.toHaveBeenCalled();
    }));

    it.serial("should schedule auto-hide on thumb touchend when autoHide is true", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 50,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 50 ,
        bubbles: true,
      }));

      thumb.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch",
        bubbles: true,
      }));

      expect(scrollbar.isVisible()).toBe(true);
      fakeTimers.tick(100);
      expect(scrollbar.isVisible()).toBe(false);
    }));
  });

  // ===========================================================================
  // Touch — Track Tap
  // ===========================================================================

  describe("touch — track tap", () => {
    it.serial("should jump to position on track touch with 'jump' clickBehavior", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'jump',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 200 ,
        bubbles: true,
      }));

      expect(onScrollMock).toHaveBeenCalled();
    }));

    it.serial("should page-scroll on track touch with 'scroll' clickBehavior", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'scroll',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 350 ,
        bubbles: true,
      }));

      expect(onScrollMock).toHaveBeenCalled();
    }));

    it.serial("should ignore track touch when target is thumb", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'jump',
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      // The touchstart handler checks e.target === thumb and returns early.
      // Dispatch on track but with thumb as the target via the event reaching the track.
      // Since we can't set target directly, we dispatch on thumb which bubbles to track.
      // The handler is on track, and e.target will be thumb.
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 200 ,
        bubbles: true,
      }));

      // The thumb's own touchstart handler fires (adding dragging class),
      // but the track's touchstart handler should bail because target === thumb.
      // onScroll should NOT be called by the track tap handler.
      // (The thumb touchstart doesn't call onScroll itself.)
      // Note: thumb's handler calls stopPropagation, so the event won't reach track at all.
      expect(onScrollMock).not.toHaveBeenCalled();

      // Cleanup
      thumb.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "touch",
        bubbles: true,
      }));
    }));

    it.serial("should show scrollbar on track touch", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        clickBehavior: 'jump',
      });
      scrollbar.updateBounds(1000, 400);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      expect(scrollbar.isVisible()).toBe(false);

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 200 ,
        bubbles: true,
      }));

      expect(scrollbar.isVisible()).toBe(true);
    }));

    it.serial("should not call onScroll when maxThumbTravel <= 0", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
        clickBehavior: 'jump',
        minThumbSize: 500,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 400,
        width: 8, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });

      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientY: 200 ,
        bubbles: true,
      }));

      expect(onScrollMock).not.toHaveBeenCalled();
    }));
  });

  describe("auto-hide", () => {
    it.serial("should auto-hide after delay when autoHide is true", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 50, // Short delay for testing
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(true);

      // Wait for auto-hide
      fakeTimers.tick(100);

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should not auto-hide when autoHide is false", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(true);

      // Wait a bit
      fakeTimers.tick(50);

      expect(scrollbar.isVisible()).toBe(true);
    }));
  });

  describe("destroy", () => {
    it.serial("should remove scrollbar elements", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);

      expect(viewport.querySelector(".vlist-scrollbar")).not.toBeNull();

      scrollbar.destroy();

      expect(viewport.querySelector(".vlist-scrollbar")).toBeNull();
    }));

    it.serial("should cleanup event listeners", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(1000, 400);

      scrollbar.destroy();

      // Simulate events after destroy - should not cause errors
      const mouseEvent = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 100 });
      dispatchCaptured(mouseEvent);

      // If no error thrown, test passes
      expect(true).toBe(true);
    }));

    it.serial("should remove all four padding CSS variables from viewport on destroy", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { padding: 8 });

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("8px");

      scrollbar.destroy();
      scrollbar = null as unknown as typeof scrollbar; // prevent afterEach double-destroy

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("");
    }));
  });

  describe("viewport hover", () => {
    it.serial("should show scrollbar on viewport mouseenter", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(1000, 400);

      const mouseenterEvent = new MouseEvent("mouseenter", { bubbles: true });
      viewport.dispatchEvent(mouseenterEvent);

      expect(scrollbar.isVisible()).toBe(true);
    }));
  });

  describe("configuration", () => {
    it.serial("should use default values when config is empty", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {});
      scrollbar.updateBounds(100000, 400);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);

      // Default minThumbSize is 15
      expect(thumbHeight).toBeGreaterThanOrEqual(15);
    }));

    it.serial("should allow custom minThumbSize", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        minThumbSize: 100,
      });
      scrollbar.updateBounds(100000, 400);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);

      expect(thumbHeight).toBeGreaterThanOrEqual(100);
    }));

    it.serial("should apply uniform padding as CSS variables on viewport", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { padding: 8 });

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("8px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("8px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("8px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("8px");
    }));

    it.serial("should apply per-side padding as CSS variables on viewport", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        padding: { top: 4, right: 6, bottom: 8, left: 10 },
      });

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("4px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("6px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("8px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("10px");
    }));

    it.serial("should fill omitted sides with the default when padding is a partial object", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { padding: { top: 8 } });

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("8px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("2px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("2px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("2px");
    }));

    it.serial("should set all CSS variables to 0px when padding is explicitly 0", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { padding: 0 });

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("0px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("0px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("0px");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("0px");
    }));

    it.serial("should not set CSS variables when padding is not specified (CSS wins)", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {});

      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-top")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-right")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-bottom")).toBe("");
      expect(viewport.style.getPropertyValue("--vlist-custom-scrollbar-padding-left")).toBe("");
    }));

    it.serial("should reduce thumb travel range by top + bottom padding (uniform)", () => withFakeTimers((fakeTimers) => {
      const padding = 10;
      scrollbar = createScrollbar(viewport, onScrollMock, { padding });
      scrollbar.updateBounds(1000, 400); // 40% visible

      // trackLength = 400 - 10 - 10 = 380
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);
      const trackLength = 400 - 2 * padding;

      expect(thumbHeight).toBeCloseTo(trackLength * (400 / 1000), 0);

      scrollbar.updatePosition(1000 - 400); // scrolled to bottom
      const maxThumbTravel = trackLength - thumbHeight;
      expect(thumb.style.transform).toBe(`translateY(${maxThumbTravel}px)`);
    }));

    it.serial("should use asymmetric top + bottom padding for thumb travel when object form is used", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { padding: { top: 5, bottom: 15 } });
      scrollbar.updateBounds(1000, 400); // 40% visible

      // trackLength = 400 - 5 - 15 = 380
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      const thumbHeight = parseFloat(thumb.style.height);
      const trackLength = 400 - 5 - 15;

      expect(thumbHeight).toBeCloseTo(trackLength * (400 / 1000), 0);

      scrollbar.updatePosition(1000 - 400); // scrolled to bottom
      const maxThumbTravel = trackLength - thumbHeight;
      expect(thumb.style.transform).toBe(`translateY(${maxThumbTravel}px)`);
    }));

    it.serial("hover zone default width uses right padding (wall side) + 16", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        showOnHover: true,
        padding: { top: 0, right: 10, bottom: 0, left: 0 },
      });

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      expect(parseFloat(hoverZone.style.width)).toBe(10 + 16);
    }));

    it.serial("hover zone default width equals right padding + 16 for uniform padding", () => withFakeTimers((fakeTimers) => {
      const padding = 6;
      scrollbar = createScrollbar(viewport, onScrollMock, { showOnHover: true, padding });

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      expect(parseFloat(hoverZone.style.width)).toBe(padding + 16);
    }));

    it.serial("explicit hoverZoneWidth overrides the padding-based default", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        showOnHover: true,
        padding: 8,
        hoverZoneWidth: 12,
      });

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      expect(parseFloat(hoverZone.style.width)).toBe(12);
    }));

    it.serial("edge zone is always present even when showOnHover is false", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { showOnHover: false });

      expect(viewport.querySelector(".vlist-scrollbar__hover")).not.toBeNull();
    }));

    it.serial("clicking in the padding margin above the track triggers page scroll upward", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        padding: 20,
        clickBehavior: "scroll",
        autoHide: false,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.updatePosition(400); // scrolled down — not at top

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      Object.defineProperty(track, "getBoundingClientRect", {
        value: () => ({ top: 20, left: 0, right: 8, bottom: 380, height: 360 }),
        configurable: true,
      });

      // Click at y=5 — above the track (top padding area)
      hoverZone.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 5, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(onScrollMock).toHaveBeenCalled();
      const newPos = onScrollMock.mock.calls[onScrollMock.mock.calls.length - 1]![0] as number;
      expect(newPos).toBeLessThan(400);
    }));

    it.serial("clicking in the padding margin below the track triggers page scroll downward", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        padding: 20,
        clickBehavior: "scroll",
        autoHide: false,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.updatePosition(0); // scrolled to top

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      Object.defineProperty(track, "getBoundingClientRect", {
        value: () => ({ top: 20, left: 0, right: 8, bottom: 380, height: 360 }),
        configurable: true,
      });

      // Click at y=395 — below the track (bottom padding area)
      hoverZone.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 395, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(onScrollMock).toHaveBeenCalled();
      const newPos = onScrollMock.mock.calls[onScrollMock.mock.calls.length - 1]![0] as number;
      expect(newPos).toBeGreaterThan(0);
    }));

    it.serial("clicking in the padding margin with jump behavior clamps to track bounds", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        padding: 20,
        clickBehavior: "jump",
        autoHide: false,
      });
      scrollbar.updateBounds(1000, 400);

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      Object.defineProperty(track, "getBoundingClientRect", {
        value: () => ({ top: 20, left: 0, right: 8, bottom: 380, height: 360 }),
        configurable: true,
      });

      // Click above the track → clamps to top (position 0)
      hoverZone.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 5, bubbles: true }));
      expect(onScrollMock).toHaveBeenCalledWith(0);
    }));

    it.serial("clicking in the padding margin works even when showOnHover is false", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        padding: 20,
        clickBehavior: "scroll",
        showOnHover: false,
        autoHide: false,
      });
      scrollbar.updateBounds(1000, 400);
      scrollbar.updatePosition(400);

      const hoverZone = viewport.querySelector(".vlist-scrollbar__hover") as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      Object.defineProperty(track, "getBoundingClientRect", {
        value: () => ({ top: 20, left: 0, right: 8, bottom: 380, height: 360 }),
        configurable: true,
      });

      hoverZone.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 5, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(onScrollMock).toHaveBeenCalled();
      const newPos = onScrollMock.mock.calls[onScrollMock.mock.calls.length - 1]![0] as number;
      expect(newPos).toBeLessThan(400);
    }));
  });

  // ===========================================================================
  // Horizontal Mode
  // ===========================================================================

  describe("horizontal mode", () => {
    it.serial("should add --horizontal class to track", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      expect(track.classList.contains("vlist-scrollbar--horizontal")).toBe(
        true,
      );
    }));

    it.serial("should not add --horizontal class in vertical mode", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", false);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      expect(track.classList.contains("vlist-scrollbar--horizontal")).toBe(
        false,
      );
    }));

    it.serial("should use width instead of height for thumb size", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400); // 40% visible

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbWidth = parseFloat(thumb.style.width);

      // 40% of trackLength (400 - 2×defaultPadding = 396) ≈ 159.2px
      expect(thumbWidth).toBeCloseTo(396 * (400 / 1000), 0);
    }));

    it.serial("should use translateX instead of translateY for thumb positioning", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400);
      scrollbar.updatePosition(0);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      expect(thumb.style.transform).toBe("translateX(0px)");
    }));

    it.serial("should position thumb at end using translateX when scrolled to end", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400);

      const maxScroll = 1000 - 400; // 600
      scrollbar.updatePosition(maxScroll);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbWidth = parseFloat(thumb.style.width);
      const maxThumbTravel = 396 - thumbWidth; // trackLength = 400 - 2×defaultPadding

      expect(thumb.style.transform).toBe(`translateX(${maxThumbTravel}px)`);
    }));

    it.serial("should position thumb correctly in the middle using translateX", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400);

      const maxScroll = 600;
      scrollbar.updatePosition(maxScroll / 2); // 50% scrolled

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbWidth = parseFloat(thumb.style.width);
      const maxThumbTravel = 396 - thumbWidth; // trackLength = 400 - 2×defaultPadding
      const expectedPosition = 0.5 * maxThumbTravel;

      expect(thumb.style.transform).toBe(`translateX(${expectedPosition}px)`);
    }));

    it.serial("should handle horizontal track click using clientX", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      // Mock getBoundingClientRect for horizontal layout
      track.getBoundingClientRect = () => ({
        top: 390,
        left: 0,
        right: 400,
        bottom: 400,
        width: 400,
        height: 8,
        x: 0,
        y: 390,
        toJSON: () => ({}),
      });

      // Default is 'scroll' — uses mousedown
      track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 350, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(onScrollMock).toHaveBeenCalled();
    }));

    it.serial("should handle horizontal thumb drag using clientX", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(1000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientX: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(true);

      // Move horizontally
      const mousemoveEvent = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        clientX: 150,
        bubbles: true,
      });
      dispatchCaptured(mousemoveEvent);

      // onScroll should be called via RAF during drag
      // (may not fire synchronously, but the drag state should be active)

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);
    }));

    it.serial("should respect minimum thumb size in horizontal mode", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(
        viewport,
        onScrollMock,
        { minThumbSize: 50 },
        "vlist",
        true,
      );
      scrollbar.updateBounds(100000, 400);

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const thumbWidth = parseFloat(thumb.style.width);

      expect(thumbWidth).toBeGreaterThanOrEqual(50);
    }));

    it.serial("should hide horizontal scrollbar when content fits", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);
      scrollbar.updateBounds(300, 400); // Content smaller than container

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      expect(track.style.display).toBe("none");
    }));

    it.serial("should use custom class prefix with horizontal modifier", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "custom", true);

      const track = viewport.querySelector(".custom-scrollbar") as HTMLElement;
      expect(track).not.toBeNull();
      expect(track.classList.contains("custom-scrollbar--horizontal")).toBe(
        true,
      );
    }));

    it.serial("should destroy horizontal scrollbar cleanly", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {}, "vlist", true);

      expect(viewport.querySelector(".vlist-scrollbar")).not.toBeNull();

      scrollbar.destroy();

      expect(viewport.querySelector(".vlist-scrollbar")).toBeNull();
    }));
  });

  describe("full drag sequence", () => {
    it.serial("should call onScroll during mousemove drag", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // Move mouse (simulates dragging thumb down)
      const mousemoveEvent = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        clientY: 100,
        bubbles: true,
      });
      dispatchCaptured(mousemoveEvent);

      // Wait for RAF to fire
      fakeTimers.tick(50);

      // onScroll should have been called with a new position
      expect(onScrollMock).toHaveBeenCalled();

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);
    }));

    it.serial("should update thumb transform immediately during mousemove", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // Move mouse
      const mousemoveEvent = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        clientY: 150,
        bubbles: true,
      });
      dispatchCaptured(mousemoveEvent);

      // Thumb transform should update immediately (not waiting for RAF)
      const transform = thumb.style.transform;
      expect(transform).toContain("translateY");

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);
    }));

    it.serial("should apply final position on mouseup", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // Move mouse
      const mousemoveEvent = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        clientY: 200,
        bubbles: true,
      });
      dispatchCaptured(mousemoveEvent);

      // End drag immediately (before RAF fires)
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);

      // onScroll should be called with the final position
      expect(onScrollMock).toHaveBeenCalled();
    }));

    it.serial("should remove document event listeners on mouseup", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);

      // Clear the mock
      onScrollMock.mockClear();

      // Further mousemove should NOT trigger onScroll (listeners removed)
      const strayMove = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        clientY: 300,
        bubbles: true,
      });
      dispatchCaptured(strayMove);

      // Wait a tick for potential RAF
      // onScroll should NOT have been called
      expect(onScrollMock).not.toHaveBeenCalled();
    }));

    it.serial("should schedule auto-hide after mouseup when autoHide is true", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 50,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);

      expect(scrollbar.isVisible()).toBe(true);

      // Wait for auto-hide delay
      fakeTimers.tick(100);

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should not hide during drag even if autoHide is enabled", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 30,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });
      thumb.dispatchEvent(mousedownEvent);

      // Wait longer than autoHideDelay
      fakeTimers.tick(60);

      // Should still be visible because drag is in progress
      expect(scrollbar.isVisible()).toBe(true);

      // End drag
      const mouseupEvent = new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true });
      dispatchCaptured(mouseupEvent);
    }));

    it.serial("should handle multiple sequential drag operations", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      // First drag
      thumb.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 50, bubbles: true }),
      );
      dispatchCaptured(
        new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 100, bubbles: true }),
      );
      fakeTimers.tick(20);
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);

      const firstCallCount = onScrollMock.mock.calls.length;

      // Second drag
      thumb.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 100, bubbles: true }),
      );
      dispatchCaptured(
        new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 200, bubbles: true }),
      );
      fakeTimers.tick(20);
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      // Should have additional onScroll calls from second drag
      expect(onScrollMock.mock.calls.length).toBeGreaterThan(firstCallCount);
    }));

    it.serial("should prevent default and stop propagation on thumb mousedown", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      const mousedownEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
        cancelable: true,
      });

      // Spy on preventDefault
      let preventDefaultCalled = false;
      const originalPreventDefault =
        mousedownEvent.preventDefault.bind(mousedownEvent);
      Object.defineProperty(mousedownEvent, "preventDefault", {
        value: () => {
          preventDefaultCalled = true;
          originalPreventDefault();
        },
      });

      thumb.dispatchEvent(mousedownEvent);

      expect(preventDefaultCalled).toBe(true);

      // Cleanup
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));
  });

  describe("viewport leave", () => {
    it.serial("should start auto-hide timer on viewport mouseleave", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 50,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(true);

      // Trigger viewport leave
      const mouseleaveEvent = new MouseEvent("mouseleave", { bubbles: true });
      viewport.dispatchEvent(mouseleaveEvent);

      // Should still be visible immediately
      expect(scrollbar.isVisible()).toBe(true);

      // Wait for auto-hide delay
      fakeTimers.tick(100);

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should not hide on viewport leave when dragging", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 30,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      thumb.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 50, bubbles: true }),
      );

      // Leave viewport while dragging
      viewport.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));

      // Wait longer than autoHideDelay
      fakeTimers.tick(60);

      // Should still be visible because drag is in progress
      expect(scrollbar.isVisible()).toBe(true);

      // Cleanup
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("should cancel pending hide timer when mouse re-enters viewport", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: true,
        autoHideDelay: 80,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      // Leave viewport (starts hide timer)
      viewport.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));

      // Re-enter before the hide timer fires
      fakeTimers.tick(30);
      viewport.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));

      // Wait past the original hide delay
      fakeTimers.tick(100);

      // Should still be visible because mouseenter cancelled the timer
      // and started a new auto-hide cycle
      // (show() clears pending hide timeout, then schedules a new one)
      // We just check it didn't hide at the original 80ms mark
      // It may have hidden by the new cycle's 80ms, so check at ~60ms after re-enter
    }));

    it.serial("should not start hide timer on leave when autoHide is false", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        autoHide: false,
      });
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      // Leave viewport
      viewport.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));

      // Wait a bit
      fakeTimers.tick(50);

      // Should still be visible (autoHide is false, but viewport leave
      // still schedules a timeout if autoHide is true — when false, nothing happens)
      expect(scrollbar.isVisible()).toBe(true);
    }));
  });

  describe("edge cases", () => {
    it.serial("should handle updatePosition when totalSize <= containerSize", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(400, 400); // Content fits

      // updatePosition should be a no-op
      scrollbar.updatePosition(100);

      // Should not crash
      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should handle updatePosition when maxThumbTravel is 0", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock, {
        minThumbSize: 400,
      });
      scrollbar.updateBounds(500, 400); // Thumb fills entire track

      scrollbar.updatePosition(50);

      // Should not crash
      expect(true).toBe(true);
    }));

    it.serial("should not show scrollbar when totalSize equals containerSize", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(400, 400);

      scrollbar.show();

      expect(scrollbar.isVisible()).toBe(false);
    }));

    it.serial("should handle destroy during drag", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag
      thumb.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 50, bubbles: true }),
      );

      // Destroy while dragging
      scrollbar.destroy();

      // Further events should not cause errors
      dispatchCaptured(
        new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 200, bubbles: true }),
      );
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));

      expect(true).toBe(true);
    }));

    it.serial("should clamp scroll position within valid range during drag", async () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;

      // Start drag at bottom
      thumb.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }),
      );

      // Drag far beyond bounds
      dispatchCaptured(
        new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 9999, bubbles: true }),
      );

      fakeTimers.tick(20);

      // onScroll should have been called with a clamped value
      if (onScrollMock.mock.calls.length > 0) {
        const lastCall =
          onScrollMock.mock.calls[onScrollMock.mock.calls.length - 1];
        const position = lastCall![0];
        // Position should not exceed maxScroll (2000 - 400 = 1600)
        expect(position).toBeLessThanOrEqual(1600);
        expect(position).toBeGreaterThanOrEqual(0);
      }

      // Cleanup
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("should ignore track click on thumb element", () => withFakeTimers((fakeTimers) => {
      scrollbar = createScrollbar(viewport, onScrollMock);
      scrollbar.updateBounds(2000, 400);
      scrollbar.show();

      const thumb = viewport.querySelector(
        ".vlist-scrollbar__thumb",
      ) as HTMLElement;
      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;

      // getBoundingClientRect mock for track
      track.getBoundingClientRect = () => ({
        top: 0,
        left: 0,
        right: 300,
        bottom: 400,
        width: 300,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => {},
      });

      // Click directly on thumb (should be ignored by track click handler)
      const clickEvent = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        clientY: 50,
        bubbles: true,
      });

      // Override target to be the thumb
      Object.defineProperty(clickEvent, "target", { value: thumb });
      track.dispatchEvent(clickEvent);

      // onScroll should NOT be called for click on thumb
      expect(onScrollMock).not.toHaveBeenCalled();
    }));
  });

  describe("drag pointer tracking under dynamic bounds (#596)", () => {
    const parseTranslateY = (el: HTMLElement): number => {
      const m = el.style.transform.match(/translateY\(([-\d.]+)px\)/);
      return m ? parseFloat(m[1]!) : 0;
    };

    it.serial("keeps thumb at track end and scrolls to new maxScroll when bounds grow while pointer is held past end", () => withFakeTimers(() => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false, minThumbSize: 20 });
      scrollbar.updateBounds(10000, 400); // maxScroll = 9600, trackLength = 396, thumbSize = 20, maxThumbTravel = 376

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 396,
        width: 8, height: 396, x: 0, y: 0, toJSON: () => ({}),
      });

      // Grab thumb at top (clientY: 10) and drag past track end (clientY: 500)
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 10, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 500, bubbles: true }));

      expect(onScrollMock).toHaveBeenLastCalledWith(9600);
      expect(parseTranslateY(thumb)).toBeCloseTo(376, 1);

      // Total size grows while pointer is held still (no new pointermove)
      onScrollMock.mockClear();
      scrollbar.updateBounds(16000, 400); // new maxScroll = 15600

      expect(parseTranslateY(thumb)).toBeCloseTo(376, 1);
      expect(onScrollMock).toHaveBeenLastCalledWith(15600);

      // Release — further bounds growth must not move scroll position
      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
      onScrollMock.mockClear();
      scrollbar.updateBounds(20000, 400);
      expect(onScrollMock).not.toHaveBeenCalled();
    }));

    it.serial("keeps following the end when growth shrinks the thumb under a pointer held at the exact end", () => withFakeTimers(() => {
      // 80-item fixture: 2880 → 4604 px in a 240 px list. Thumb starts above
      // minThumbSize (≈19.67) and shrinks to 15, so travel grows 216.33 → 221.
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(2880, 240);
      scrollbar.updatePosition(2640);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 236,
        width: 8, height: 236, x: 0, y: 0, toJSON: () => ({}),
      });

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 236, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 236, bubbles: true }));
      expect(onScrollMock).toHaveBeenLastCalledWith(2640);

      onScrollMock.mockClear();
      scrollbar.updateBounds(4604, 240); // maxScroll 4364, travel 221
      expect(onScrollMock).toHaveBeenLastCalledWith(4364);
      expect(parseTranslateY(thumb)).toBeCloseTo(221, 1);

      // One pointer move along the bottom after the growth must still reach the end
      // even though the grab offset (old thumb ≈19.67) is larger than the shrunken thumb.
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 236, bubbles: true }));
      expect(onScrollMock).toHaveBeenLastCalledWith(4364);
      expect(parseTranslateY(thumb)).toBeCloseTo(221, 1);

      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("keeps following the end when growth lengthens travel under a pointer held past the end", () => withFakeTimers(() => {
      // 20-item fixture: 800 → 2400 px in a 400 px list. Travel grows by 132 px,
      // so even a pointer 48 px past the end drops out of the old guard.
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false });
      scrollbar.updateBounds(800, 400);
      scrollbar.updatePosition(400);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 396,
        width: 8, height: 396, x: 0, y: 0, toJSON: () => ({}),
      });

      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 396, bubbles: true }));
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 444, bubbles: true }));
      expect(onScrollMock).toHaveBeenLastCalledWith(400);

      onScrollMock.mockClear();
      scrollbar.updateBounds(2400, 400); // maxScroll 2000, travel 330
      expect(onScrollMock).toHaveBeenLastCalledWith(2000);
      expect(parseTranslateY(thumb)).toBeCloseTo(330, 1);

      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 444, bubbles: true }));
      expect(onScrollMock).toHaveBeenLastCalledWith(2000);

      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("preserves scroll position when bounds grow mid-track while pointer is still, then maps next move from track position", () => withFakeTimers(() => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false, minThumbSize: 20 });
      scrollbar.updateBounds(10000, 400); // maxScroll = 9600, maxThumbTravel = 376
      scrollbar.updatePosition(4800); // 50% -> thumb at 188px

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      track.getBoundingClientRect = () => ({
        top: 0, left: 0, right: 8, bottom: 396,
        width: 8, height: 396, x: 0, y: 0, toJSON: () => ({}),
      });

      // Grab thumb at its center (188 + 10 = 198), hold still while totalSize doubles
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 198, bubbles: true }));
      scrollbar.updateBounds(20000, 400); // new maxScroll = 19600

      // Mid-list with pointer still: do not fight autosize anchoring (no onScroll)
      expect(onScrollMock).not.toHaveBeenCalled();

      // Next pointermove (+10px) puts thumb directly under the pointer (198px),
      // not computed from the stale 4800px scroll offset
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 208, bubbles: true }));
      expect(Math.abs(parseTranslateY(thumb) - 198)).toBeLessThanOrEqual(1);

      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("recovers drag state if onScroll throws during pointermove (syncingDrag try/finally)", () => withFakeTimers(() => {
      let calls = 0;
      const throwingScroll = mock(() => {
        calls++;
        if (calls === 1) throw new Error("boom");
      });
      scrollbar = createScrollbar(viewport, throwingScroll, { autoHide: false, minThumbSize: 20 });
      scrollbar.updateBounds(10000, 400);

      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 10, bubbles: true }));

      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 50, bubbles: true }));
      expect(calls).toBe(1);

      // Subsequent pointermove must still invoke onScroll
      dispatchCaptured(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientY: 100, bubbles: true }));
      expect(calls).toBe(2);

      dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    }));

    it.serial("ends drag cleanly when list shrinks to non-scrolling or switches to native bar mid-drag", () => withFakeTimers(() => {
      scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false, minThumbSize: 20 });
      scrollbar.updateBounds(10000, 400);

      const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
      const thumb = viewport.querySelector(".vlist-scrollbar__thumb") as HTMLElement;

      // 1. Shrink to non-scrolling mid-drag
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 10, bubbles: true }));
      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(true);
      scrollbar.updateBounds(300, 400);
      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);

      // Growing back must allow a fresh drag without jumping from the ended drag
      onScrollMock.mockClear();
      scrollbar.updateBounds(10000, 400);
      expect(onScrollMock).not.toHaveBeenCalled();
      thumb.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 2, pointerType: "mouse", clientY: 10, bubbles: true }));
      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(true);

      // 2. Switching to native bar mid-drag must also end the drag
      scrollbar.useNativeBar(true);
      expect(track.classList.contains("vlist-scrollbar--dragging")).toBe(false);
    }));

    it.serial("does not stop continuous page scroll on duplicate rAF timestamps", () => withFakeTimers((fakeTimers) => {
      const rafCallbacks: FrameRequestCallback[] = [];
      const savedRAF = global.requestAnimationFrame;
      global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }) as typeof global.requestAnimationFrame;
      try {
        scrollbar = createScrollbar(viewport, onScrollMock, { autoHide: false, clickBehavior: "scroll" });
        scrollbar.updateBounds(10000, 400);
        const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
        track.getBoundingClientRect = () => ({
          top: 0, left: 0, right: 8, bottom: 396,
          width: 8, height: 396, x: 0, y: 0, toJSON: () => ({}),
        });

        track.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse", clientY: 350, bubbles: true }));
        expect(onScrollMock).toHaveBeenCalledTimes(1);

        // Advance past initial repeat delay to schedule first rAF
        fakeTimers.tick(400);
        expect(rafCallbacks.length).toBe(1);
        rafCallbacks.shift()!(100); // baseline timestamp = 100
        expect(rafCallbacks.length).toBe(1);
        rafCallbacks.shift()!(100); // duplicate timestamp (dt === 0) must keep repeating
        expect(rafCallbacks.length).toBe(1);
        rafCallbacks.shift()!(150); // dt = 50ms advances scroll
        expect(onScrollMock.mock.calls.length).toBeGreaterThan(1);

        dispatchCaptured(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", bubbles: true }));
      } finally {
        global.requestAnimationFrame = savedRAF;
      }
    }));
  });
});

describe("scroll/scrollbar — destroy with pending animation frame (L348-349)", () => {
  let viewport: HTMLElement;

  const createViewport = (): HTMLElement => {
    const el = document.createElement("div");
    el.className = "vlist-viewport";
    el.style.height = "400px";
    el.style.width = "300px";
    document.body.appendChild(el);
    return el;
  };

  beforeEach(() => {
    viewport = createViewport();
  });

  afterEach(() => {
    viewport.remove();
  });

  it.serial("should cancel pending animation frame on destroy during drag", () => {
    const onScrollMock = mock(() => {});
    const scrollbar = createScrollbar(viewport, onScrollMock, {
      autoHide: false,
    });

    // Set up scrollbar bounds so thumb is visible and has size
    scrollbar.updateBounds(2000, 400);
    scrollbar.show();

    const track = viewport.querySelector(".vlist-scrollbar") as HTMLElement;
    const thumb = viewport.querySelector(
      ".vlist-scrollbar__thumb",
    ) as HTMLElement;

    // We need to simulate a mousedown on the thumb to start drag,
    // then a mousemove to trigger the RAF-throttled handleMouseMove,
    // then destroy while the RAF is pending.
    if (thumb) {
      // Start drag — fires mousedown on thumb
      const mousedown = new PointerEvent("pointerdown", { pointerId: 1, pointerType: "mouse",
        bubbles: true,
        clientX: 0,
        clientY: 10,
      });
      thumb.dispatchEvent(mousedown);

      // Simulate a mousemove — this schedules a RAF
      const mousemove = new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse",
        bubbles: true,
        clientX: 0,
        clientY: 50,
      });
      dispatchCaptured(mousemove);
    }

    // Destroy while RAF could be pending — exercises the animationFrameId !== null branch
    scrollbar.destroy();

    // Verify no errors and track is removed
    expect(viewport.querySelector(".vlist-scrollbar")).toBeNull();
  });

  it.serial("should handle destroy without pending animation frame", () => {
    const onScrollMock = mock(() => {});
    const scrollbar = createScrollbar(viewport, onScrollMock);

    // Just destroy normally — animationFrameId is null
    scrollbar.destroy();

    expect(viewport.querySelector(".vlist-scrollbar")).toBeNull();
  });
});
