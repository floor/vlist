/**
 * vlist — Autosize Plugin Tests
 * Tests for: factory shape, validation, setup (size cache replacement,
 * ResizeObserver wiring, onCommit observation), idle flush, destroy cleanup.
 *
 * Adapted from v1 withAutoSize feature tests to v2 PluginContext API.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "bun:test";

import { autosize } from "../../../src/plugins/autosize/plugin";
import type { VListItem } from "../../../src/types";
import { createPluginMockContext } from "../../helpers/plugin-context";
import { setupDOM, teardownDOM, createMockResizeObserver } from "../../helpers/dom";

// =============================================================================
// JSDOM Setup
// =============================================================================

beforeAll(() => {
  // Install a ResizeObserver that fires synchronously with configurable sizes.
  // The default setupDOM() mock uses contentRect but the autosize plugin reads
  // borderBoxSize[0], so we override it after setupDOM.
  setupDOM({ immediateResize: false });

  // Override ResizeObserver to fire synchronously with borderBoxSize data
  // (matching the structure the autosize plugin reads)
  (global as any).ResizeObserver = class {
    callback: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.callback = cb;
    }
    observe(target: Element): void {
      const el = target as HTMLElement;
      const hasIndex = el.dataset?.index != null;
      // Items get size 80; container gets size 300×500
      const blockSize = hasIndex ? 80 : 500;
      const inlineSize = hasIndex ? 80 : 300;
      this.callback(
        [
          {
            target,
            contentRect: {
              width: inlineSize,
              height: blockSize,
              top: 0,
              left: 0,
              bottom: blockSize,
              right: inlineSize,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            } as DOMRectReadOnly,
            borderBoxSize: [
              { blockSize, inlineSize } as ResizeObserverSize,
            ],
            contentBoxSize: [
              { blockSize, inlineSize } as ResizeObserverSize,
            ],
            devicePixelContentBoxSize: [],
          } as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver,
      );
    }
    unobserve(): void {}
    disconnect(): void {}
  };
});

afterAll(() => {
  teardownDOM();
});

// =============================================================================
// Helpers
// =============================================================================

interface TestItem extends VListItem {
  id: number;
  name: string;
}

const createTestItems = (count: number): TestItem[] =>
  Array.from({ length: count }, (_, i) => ({ id: i + 100, name: `Item ${i}` }));

// =============================================================================
// Factory Tests
// =============================================================================

describe("autosize factory", () => {
  it("should return a VListPlugin with correct name and priority", () => {
    const plugin = autosize<TestItem>();
    expect(plugin.name).toBe("autosize");
    expect(plugin.priority).toBe(5);
    expect(typeof plugin.setup).toBe("function");
    expect(typeof plugin.destroy).toBe("function");
  });

  it("should return independent instances", () => {
    const a = autosize<TestItem>();
    const b = autosize<TestItem>();
    expect(a).not.toBe(b);
  });

  it("should accept gap config", () => {
    const plugin = autosize<TestItem>({ gap: 8 });
    expect(plugin.name).toBe("autosize");
  });
});

// =============================================================================
// Setup Tests
// =============================================================================

describe("autosize setup", () => {
  let mockCtx: ReturnType<typeof createPluginMockContext<TestItem>>;

  beforeEach(() => {
    mockCtx = createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerWidth: 300,
      containerHeight: 500,
    });
  });

  afterEach(() => {
    mockCtx.cleanup();
  });

  it("should call setSizeConfig during setup", () => {
    let sizeFnRegistered = false;
    mockCtx.ctx.sizes.setConfig = () => { sizeFnRegistered = true; };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);
    plugin.destroy!();

    expect(sizeFnRegistered).toBe(true);
  });

  it("should register destroy handler during setup", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    expect(mockCtx.destroyHandlers.length).toBeGreaterThan(0);

    plugin.destroy!();
  });

  it("should register isMeasured method", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const isMeasured = mockCtx.methods.get("isMeasured") as ((index: number) => boolean) | undefined;
    expect(typeof isMeasured).toBe("function");
    expect(isMeasured!(0)).toBe(false);

    plugin.destroy!();
  });

  it("should register setMeasuredSize method", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const setMeasuredSize = mockCtx.methods.get("setMeasuredSize") as ((index: number, size: number) => void) | undefined;
    expect(typeof setMeasuredSize).toBe("function");

    plugin.destroy!();
  });

  it("should register getMeasuredCount method", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const getMeasuredCount = mockCtx.methods.get("getMeasuredCount") as (() => number) | undefined;
    expect(typeof getMeasuredCount).toBe("function");
    expect(getMeasuredCount!()).toBe(0);

    plugin.destroy!();
  });

  it("should have onCommit hook", () => {
    const plugin = autosize<TestItem>();
    expect(plugin.hooks).toBeDefined();
    expect(typeof plugin.hooks?.onCommit).toBe("function");
  });

  it("should have onIdle hook", () => {
    const plugin = autosize<TestItem>();
    expect(typeof plugin.hooks?.onIdle).toBe("function");
  });
});

// =============================================================================
// Measured Size Tracking
// =============================================================================

describe("autosize measured size tracking", () => {
  let mockCtx: ReturnType<typeof createPluginMockContext<TestItem>>;

  beforeEach(() => {
    mockCtx = createPluginMockContext(createTestItems(10), {
      itemSize: 50,
    });
  });

  afterEach(() => {
    mockCtx.cleanup();
  });

  it("isMeasured returns false before measurement, true after setMeasuredSize", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const isMeasured = mockCtx.methods.get("isMeasured") as (index: number) => boolean;
    const setMeasuredSize = mockCtx.methods.get("setMeasuredSize") as (index: number, size: number) => void;
    const getMeasuredCount = mockCtx.methods.get("getMeasuredCount") as () => number;

    expect(isMeasured(0)).toBe(false);
    expect(getMeasuredCount()).toBe(0);

    setMeasuredSize(0, 80);

    expect(isMeasured(0)).toBe(true);
    expect(getMeasuredCount()).toBe(1);

    plugin.destroy!();
  });

  it("getMeasuredCount increments for each measured item", () => {
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const setMeasuredSize = mockCtx.methods.get("setMeasuredSize") as (index: number, size: number) => void;
    const getMeasuredCount = mockCtx.methods.get("getMeasuredCount") as () => number;

    setMeasuredSize(0, 80);
    setMeasuredSize(1, 90);
    setMeasuredSize(2, 70);

    expect(getMeasuredCount()).toBe(3);

    plugin.destroy!();
  });
});

// =============================================================================
// onCommit Hook Tests
// =============================================================================

describe("autosize onCommit hook", () => {
  let mockCtx: ReturnType<typeof createPluginMockContext<TestItem>>;

  beforeEach(() => {
    mockCtx = createPluginMockContext(createTestItems(10), {
      itemSize: 50,
    });
  });

  afterEach(() => {
    mockCtx.cleanup();
  });

  it("onCommit observes unmeasured rendered elements", () => {
    const observedElements: Element[] = [];
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(el: Element): void { observedElements.push(el); }
      unobserve(): void {}
      disconnect(): void {}
    };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // Simulate a rendered element for index 0
    const el = document.createElement("div");
    el.setAttribute("data-index", "0");
    mockCtx.dom.content.appendChild(el);
    mockCtx.ctx.dom.renderedElement = (idx: number) => (idx === 0 ? el : null);

    const state = mockCtx.engineState;
    state.visibleCount = 1;
    state.visibleIndices[0] = 0;

    plugin.hooks!.onCommit!(state);

    expect(observedElements.includes(el)).toBe(true);

    plugin.destroy!();
  });

  it("onCommit skips already-measured items", () => {
    const observedElements: Element[] = [];
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(el: Element): void { observedElements.push(el); }
      unobserve(): void {}
      disconnect(): void {}
    };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // Pre-measure index 0
    const setMeasuredSize = mockCtx.methods.get("setMeasuredSize") as (index: number, size: number) => void;
    setMeasuredSize(0, 80);

    const el = document.createElement("div");
    el.setAttribute("data-index", "0");
    mockCtx.dom.content.appendChild(el);
    mockCtx.ctx.dom.renderedElement = (idx: number) => (idx === 0 ? el : null);

    const state = mockCtx.engineState;
    state.visibleCount = 1;
    state.visibleIndices[0] = 0;

    plugin.hooks!.onCommit!(state);

    // Already measured — should not observe again
    expect(observedElements.includes(el)).toBe(false);

    plugin.destroy!();
  });

  it("onCommit clears explicit size so ResizeObserver can measure natural size", () => {
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const el = document.createElement("div");
    el.setAttribute("data-index", "0");
    el.style.height = "50px"; // explicit size set by commit phase
    mockCtx.dom.content.appendChild(el);
    mockCtx.ctx.dom.renderedElement = (idx: number) => (idx === 0 ? el : null);

    const state = mockCtx.engineState;
    state.visibleCount = 1;
    state.visibleIndices[0] = 0;

    plugin.hooks!.onCommit!(state);

    // height should be cleared so ResizeObserver can measure natural size
    expect(el.style.height).toBe("");

    plugin.destroy!();
  });
});

// =============================================================================
// onIdle Hook Tests
// =============================================================================

describe("autosize onIdle hook", () => {
  it("onIdle is safe to call when no pending content update", () => {
    const mockCtx = createPluginMockContext(createTestItems(5), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // onIdle with no pending update should not throw
    expect(() => plugin.hooks!.onIdle!()).not.toThrow();

    plugin.destroy!();
    mockCtx.cleanup();
  });
});

// =============================================================================
// Destroy Tests
// =============================================================================

describe("autosize destroy", () => {
  it("should clean up on destroy without errors", () => {
    const mockCtx = createPluginMockContext(createTestItems(10), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    expect(() => plugin.destroy!()).not.toThrow();

    mockCtx.cleanup();
  });

  it("should be safe to call destroy twice", () => {
    const mockCtx = createPluginMockContext(createTestItems(10), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    plugin.destroy!();
    expect(() => plugin.destroy!()).not.toThrow();

    mockCtx.cleanup();
  });

  it("should handle destroy before setup (no observer)", () => {
    const plugin = autosize<TestItem>();
    expect(() => plugin.destroy!()).not.toThrow();
  });

  it("destroyHandlers registered during setup disconnect the observer", () => {
    let disconnectCalled = false;
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void { disconnectCalled = true; }
    };

    const mockCtx = createPluginMockContext(createTestItems(5), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // Run the registered destroy handlers (simulates what createVList does on destroy)
    for (const handler of mockCtx.destroyHandlers) handler();

    expect(disconnectCalled).toBe(true);

    mockCtx.cleanup();
  });

  it("plugin.destroy() disconnects observer", () => {
    let disconnectCalled = false;
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void { disconnectCalled = true; }
    };

    const mockCtx = createPluginMockContext(createTestItems(5), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    plugin.destroy!();

    expect(disconnectCalled).toBe(true);

    mockCtx.cleanup();
  });

  it("plugin.destroy() is safe to call after destroyHandlers run", () => {
    let disconnectCallCount = 0;
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.callback = cb; }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void { disconnectCallCount++; }
    };

    const mockCtx = createPluginMockContext(createTestItems(5), { itemSize: 50 });
    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // Simulate normal lifecycle: handler runs first, then plugin.destroy() is called
    for (const handler of mockCtx.destroyHandlers) handler();
    expect(() => plugin.destroy!()).not.toThrow();

    mockCtx.cleanup();
  });
});

// =============================================================================
// Gap Config Tests
// =============================================================================

describe("autosize gap config", () => {
  it("should use gap=0 by default (sizeFn returns estimated size)", () => {
    let capturedSizeFn: ((index: number) => number) | null = null;
    const mockCtx = createPluginMockContext(createTestItems(5), { itemSize: 60 });
    mockCtx.ctx.sizes.setConfig = (fn: (index: number) => number) => {
      capturedSizeFn = fn;
    };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    // Before any measurements, sizeFn returns the estimated size (60)
    expect(capturedSizeFn).not.toBeNull();
    expect(capturedSizeFn!(0)).toBe(60);

    plugin.destroy!();
    mockCtx.cleanup();
  });
});

// =============================================================================
// Anchor Preservation & Scroll Compensation
// =============================================================================

describe("autosize anchor preservation", () => {
  /**
   * Creates a ResizeObserver mock that captures the callback so tests can
   * trigger measurements manually with controlled sizes.
   */
  function createControllableRO() {
    let roCallback: ResizeObserverCallback | null = null;
    const observed = new Map<Element, number>();

    class ControllableRO {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe(el: Element): void {
        const idx = parseInt((el as HTMLElement).getAttribute("data-index") ?? "0", 10);
        observed.set(el, idx);
      }
      unobserve(el: Element): void { observed.delete(el); }
      disconnect(): void { observed.clear(); }
    }

    function triggerMeasurement(el: HTMLElement, size: number): void {
      roCallback!(
        [{
          target: el,
          contentRect: { width: size, height: size, top: 0, left: 0, bottom: size, right: size, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly,
          borderBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          contentBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          devicePixelContentBoxSize: [],
        } as ResizeObserverEntry],
        null as unknown as ResizeObserver,
      );
    }

    (global as any).ResizeObserver = ControllableRO;
    return { triggerMeasurement, observed };
  }

  function setupAnchorTest() {
    const { triggerMeasurement, observed } = createControllableRO();

    const mockCtx = createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerHeight: 300,
    });

    // Wire setSizeConfig so the plugin's sizeFn is actually used
    let pluginSizeFn: ((index: number) => number) | null = null;
    mockCtx.ctx.sizes.setConfig = (fn: (index: number) => number) => {
      pluginSizeFn = fn;
    };

    // rebuildSizeCache is called after measurements — track calls
    let rebuildCount = 0;
    mockCtx.ctx.sizes.rebuild = () => { rebuildCount++; };

    // forceRender tracking
    let forceRenderCount = 0;
    mockCtx.ctx.render.force = () => { forceRenderCount++; };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    return {
      mockCtx,
      plugin,
      triggerMeasurement,
      observed,
      get rebuildCount() { return rebuildCount; },
      get forceRenderCount() { return forceRenderCount; },
      getSizeFn: () => pluginSizeFn,
    };
  }

  function addElement(content: HTMLElement, index: number): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute("data-index", String(index));
    content.appendChild(el);
    return el;
  }

  it("compensates scroll when item above viewport is measured larger", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;

    // Step 1: item 2 is visible, observe it
    state.startIndex = 0;
    state.scrollPosition = 0;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = i;

    const el = addElement(mockCtx.dom.content, 2);
    plugin.hooks!.onCommit!(state);

    // Step 2: scroll down so item 2 is above viewport
    state.startIndex = 5;
    state.scrollPosition = 250;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 5 + i;

    // Measure at 80px instead of estimated 50px → delta = +30
    triggerMeasurement(el, 80);

    // scrollTo should have been called with 250 + 30 = 280
    expect(mockCtx.scrollCalls).toContain(280);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("does not compensate scroll when item inside viewport is measured", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;

    // Item 7 is inside viewport
    state.startIndex = 5;
    state.scrollPosition = 250;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 5 + i;

    const el = addElement(mockCtx.dom.content, 7);
    plugin.hooks!.onCommit!(state);

    const scrollCallsBefore = mockCtx.scrollCalls.length;
    triggerMeasurement(el, 80);

    // No scroll compensation — item is at or after startIndex
    expect(mockCtx.scrollCalls.length).toBe(scrollCallsBefore);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("does not compensate scroll when item below viewport is measured", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;

    // Step 1: item 15 is visible, observe it
    state.startIndex = 13;
    state.scrollPosition = 650;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 13 + i;

    const el = addElement(mockCtx.dom.content, 15);
    plugin.hooks!.onCommit!(state);

    // Step 2: scroll back up so item 15 is below viewport
    state.startIndex = 5;
    state.scrollPosition = 250;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 5 + i;

    const scrollCallsBefore = mockCtx.scrollCalls.length;
    triggerMeasurement(el, 80);

    // No scroll compensation — item is below startIndex (15 >= 5 is true,
    // but the compensation check is index < firstVisible)
    // Actually item 15 is AFTER startIndex 5, so no compensation
    expect(mockCtx.scrollCalls.length).toBe(scrollCallsBefore);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("snaps to end when at end and item above resizes", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;
    const viewport = mockCtx.dom.viewport;

    // Make scrollTo update engineState so snapToEnd works correctly
    mockCtx.ctx.scroll.to = (pos: number) => {
      mockCtx.scrollCalls.push(pos);
      state.scrollPosition = pos;
    };

    // Step 1: item 3 was visible, observe it
    state.startIndex = 0;
    state.scrollPosition = 0;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = i;

    const el = addElement(mockCtx.dom.content, 3);
    plugin.hooks!.onCommit!(state);

    // Step 2: scroll to end (maxScroll = 1000 - 300 = 700, within END_THRESHOLD)
    state.startIndex = 14;
    state.scrollPosition = 700;
    state.totalItems = 20;
    state.prevRangeEnd = 19;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 14 + i;

    // scrollHeight must be dynamic: updateContentSize sets content.style.height,
    // and snapToEnd re-reads scrollHeight after reflow. Simulate by tracking
    // content height and returning it via a getter.
    let fakeScrollHeight = 1000;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => fakeScrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: 300, configurable: true });

    // rebuildSizeCache + updateContentSize simulate the total growing by 30
    mockCtx.ctx.sizes.rebuild = () => {};
    mockCtx.ctx.render.contentSize = () => { fakeScrollHeight = 1030; };

    triggerMeasurement(el, 80);

    // Compensation: scrollTo(700 + 30 = 730), then snap: scrollTo(1030 - 300 = 730)
    // Both happen — compensation and snap-to-end
    expect(mockCtx.scrollCalls).toContain(730);
    expect(mockCtx.scrollCalls.length).toBeGreaterThanOrEqual(1);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("compensates scroll for overscan items above the visible viewport edge", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;

    // Step 1: item 3 is in the rendered range, observe it
    state.startIndex = 0;
    state.scrollPosition = 0;
    state.visibleCount = 10;
    for (let i = 0; i < 10; i++) state.visibleIndices[i] = i;

    const el3 = addElement(mockCtx.dom.content, 3);
    plugin.hooks!.onCommit!(state);

    // Step 2: scroll down. startIndex=3 (includes overscan), but
    // scrollPosition=250 means the first truly visible item is 5 (250/50).
    // Item 3 is rendered via overscan but sits above the viewport edge.
    state.startIndex = 3;
    state.scrollPosition = 250;
    state.visibleCount = 10;
    for (let i = 0; i < 10; i++) state.visibleIndices[i] = 3 + i;

    // Measure item 3 at 80px instead of estimated 50px → delta = +30
    triggerMeasurement(el3, 80);

    // Item 3 is above the true first visible (index 5), so scroll
    // compensation fires: scrollTo(250 + 30 = 280)
    expect(mockCtx.scrollCalls).toContain(280);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("accumulates deltas from multiple items above viewport", () => {
    const { mockCtx, plugin, triggerMeasurement } = setupAnchorTest();
    const state = mockCtx.engineState;

    // Step 1: items 2 and 4 are visible, observe them
    state.startIndex = 0;
    state.scrollPosition = 0;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = i;

    const el2 = addElement(mockCtx.dom.content, 2);
    const el4 = addElement(mockCtx.dom.content, 4);
    plugin.hooks!.onCommit!(state);

    // Step 2: scroll down so both are above viewport
    state.startIndex = 10;
    state.scrollPosition = 500;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 10 + i;

    // Each measurement fires the observer callback independently. A scroll
    // write updates engineState.scrollPosition (matching the real adapter), so
    // compensations accumulate off the running position.
    triggerMeasurement(el2, 80); // +30 → scrollTo(500 + 30 = 530)
    triggerMeasurement(el4, 90); // +40 → scrollTo(530 + 40 = 570)

    expect(mockCtx.scrollCalls).toContain(530);
    expect(mockCtx.scrollCalls).toContain(570);

    plugin.destroy!();
    mockCtx.cleanup();
  });
});

// =============================================================================
// End-Pinning — scrollToIndex(last, "end") keeps snapping after measurements
// =============================================================================

describe("autosize end-pinning", () => {
  function createControllableRO() {
    let roCallback: ResizeObserverCallback | null = null;
    const observed = new Map<Element, number>();

    class ControllableRO {
      constructor(cb: ResizeObserverCallback) { roCallback = cb; }
      observe(el: Element): void {
        const idx = parseInt((el as HTMLElement).getAttribute("data-index") ?? "0", 10);
        observed.set(el, idx);
      }
      unobserve(el: Element): void { observed.delete(el); }
      disconnect(): void { observed.clear(); }
    }

    function triggerMeasurement(el: HTMLElement, size: number): void {
      roCallback!(
        [{
          target: el,
          contentRect: { width: size, height: size, top: 0, left: 0, bottom: size, right: size, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly,
          borderBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          contentBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          devicePixelContentBoxSize: [],
        } as ResizeObserverEntry],
        null as unknown as ResizeObserver,
      );
    }

    (global as any).ResizeObserver = ControllableRO;
    return { triggerMeasurement, observed };
  }

  function addElement(content: HTMLElement, index: number): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute("data-index", String(index));
    content.appendChild(el);
    return el;
  }

  function setupPinTest() {
    const { triggerMeasurement, observed } = createControllableRO();

    const mockCtx = createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerHeight: 300,
    });

    let pluginSizeFn: ((index: number) => number) | null = null;
    mockCtx.ctx.sizes.setConfig = (fn: (index: number) => number) => {
      pluginSizeFn = fn;
    };

    mockCtx.ctx.sizes.rebuild = () => {};

    let forceRenderCount = 0;
    mockCtx.ctx.render.force = () => { forceRenderCount++; };

    // Capture the scrollToIndexFn registered by the plugin
    let scrollToIndexFn: ((index: number, align: string, behavior?: string) => void | false) | null = null;
    mockCtx.ctx.scroll.setToIndexFn = (fn: any) => { scrollToIndexFn = fn; };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    return {
      mockCtx,
      plugin,
      triggerMeasurement,
      observed,
      get forceRenderCount() { return forceRenderCount; },
      simulateScrollToIndex: (index: number, align: string, behavior?: string) => scrollToIndexFn?.(index, align, behavior),
    };
  }

  it("does NOT snap on idle just because pinnedToEnd is set", () => {
    const { mockCtx, plugin, simulateScrollToIndex } = setupPinTest();
    const state = mockCtx.engineState;
    const viewport = mockCtx.dom.viewport;

    // Simulate scrollToIndex(19, "end") — sets pinnedToEnd
    simulateScrollToIndex(19, "end");

    state.scrollPosition = 650;
    state.scrollDirection = 0;
    state.totalItems = 20;

    Object.defineProperty(viewport, "scrollHeight", {
      get: () => 1000,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: 300, configurable: true });

    const scrollCallsBefore = mockCtx.scrollCalls.length;
    plugin.hooks!.onIdle!();

    // onIdle no longer snaps for pinnedToEnd — that's handled by
    // ResizeObserver and dynamic scroll targets, avoiding the 100ms chop
    expect(mockCtx.scrollCalls.length).toBe(scrollCallsBefore);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("snaps to end in ResizeObserver when pinned and not scrolling", () => {
    const { mockCtx, plugin, triggerMeasurement, simulateScrollToIndex } = setupPinTest();
    const state = mockCtx.engineState;

    // Render item 18 and observe it
    state.startIndex = 14;
    state.scrollPosition = 700;
    state.scrollDirection = 0; // not scrolling (after animation ended)
    state.totalItems = 20;
    state.prevRangeEnd = 19;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 14 + i;

    const el = addElement(mockCtx.dom.content, 18);
    plugin.hooks!.onCommit!(state);

    // Activate pin
    simulateScrollToIndex(19, "end");

    // End detection reads the size cache (the virtual source of truth), not the
    // native scrollHeight — so with a logical handler the content edge is never
    // mistaken for the list end. Grow the cache total when content size updates.
    let total = 1000;
    mockCtx.ctx.sizes.cache.getTotalSize = () => total;
    mockCtx.ctx.render.contentSize = () => { total = 1050; };

    // Measure item 18 at 80px (bigger than 50px estimated)
    triggerMeasurement(el, 80);

    // Should snap: maxScroll = 1050 - 300 = 750
    expect(mockCtx.scrollCalls).toContain(750);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("publishes the content height during a smooth jump to the end, then snaps when it finishes", () => {
    const { triggerMeasurement } = createControllableRO();
    const mockCtx = createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerHeight: 300,
    });
    const published: number[] = [];
    mockCtx.ctx.render.contentSize = (size: number) => { published.push(size); };

    let finish: (() => void) | undefined;
    mockCtx.ctx.scroll.smoothTo = (_target, _duration, _easing, onComplete) => {
      finish = onComplete;
    };
    let scrollToIndex: ((index: number, align: string, behavior?: string) => void) | null = null;
    mockCtx.ctx.scroll.setToIndexFn = (fn) => { scrollToIndex = fn; };

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const state = mockCtx.engineState;
    state.scrollDirection = 1;
    state.totalItems = 20;
    state.prevRangeEnd = 4;
    state.visibleCount = 1;
    state.visibleIndices[0] = 3;
    const el = addElement(mockCtx.dom.content, 3);
    plugin.hooks!.onCommit!(state);

    scrollToIndex!(19, "end", "smooth");
    published.length = 0;
    mockCtx.scrollCalls.length = 0;

    // Larger than the 50px estimate, and not near the end, so a normal scroll
    // would defer the height write. The jump is still in flight.
    triggerMeasurement(el, 200);

    expect(published).toEqual([1150]);
    expect(mockCtx.scrollCalls).toEqual([]);

    finish!();

    // 20 items were 50px; index 3 is now 200. End is 1150 - 300.
    expect(mockCtx.scrollCalls).toEqual([850]);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("does NOT snap during active smooth scroll even when pinned", () => {
    const { mockCtx, plugin, triggerMeasurement, simulateScrollToIndex } = setupPinTest();
    const state = mockCtx.engineState;
    const viewport = mockCtx.dom.viewport;

    state.startIndex = 14;
    state.scrollPosition = 500;
    state.scrollDirection = 1; // actively scrolling down
    state.totalItems = 20;
    state.prevRangeEnd = 19;
    state.visibleCount = 6;
    for (let i = 0; i < 6; i++) state.visibleIndices[i] = 14 + i;

    const el = addElement(mockCtx.dom.content, 18);
    plugin.hooks!.onCommit!(state);

    // Use "smooth" behavior so animatingToEnd is set — prevents snap during animation
    simulateScrollToIndex(19, "end", "smooth");

    let fakeScrollHeight = 1050;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => fakeScrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: 300, configurable: true });

    mockCtx.ctx.render.contentSize = () => { fakeScrollHeight = 1050; };

    triggerMeasurement(el, 80);

    // During smooth scroll animation (animatingToEnd=true), pinnedToEnd
    // should NOT snap to avoid fighting the animation. Content size IS updated
    // via the nearEnd path, but snapToEnd is deferred until animation completes.
    expect(mockCtx.scrollCalls).not.toContain(750);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("clears pin when scrollToIndex targets a non-end item", () => {
    const { mockCtx, plugin, simulateScrollToIndex } = setupPinTest();
    const state = mockCtx.engineState;
    const viewport = mockCtx.dom.viewport;

    // Pin to end
    simulateScrollToIndex(19, "end");

    // Now scroll to middle
    simulateScrollToIndex(10, "start");

    // Trigger idle — should NOT snap since pin was cleared
    state.scrollPosition = 500;
    state.scrollDirection = 0;
    state.totalItems = 20;

    let fakeScrollHeight = 1000;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => fakeScrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: 300, configurable: true });

    const scrollCallsBefore = mockCtx.scrollCalls.length;
    plugin.hooks!.onIdle!();

    // No snap — pin was cleared
    expect(mockCtx.scrollCalls.length).toBe(scrollCallsBefore);

    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("clears pin on wheel event (user takes control)", () => {
    const { mockCtx, plugin, simulateScrollToIndex } = setupPinTest();
    const state = mockCtx.engineState;
    const viewport = mockCtx.dom.viewport;

    // Pin to end
    simulateScrollToIndex(19, "end");

    // User scrolls with mouse wheel
    viewport.dispatchEvent(new Event("wheel"));

    // Trigger idle — should NOT snap since wheel cleared the pin
    state.scrollPosition = 500;
    state.scrollDirection = 0;
    state.totalItems = 20;

    let fakeScrollHeight = 1000;
    Object.defineProperty(viewport, "scrollHeight", {
      get: () => fakeScrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", { value: 300, configurable: true });

    const scrollCallsBefore = mockCtx.scrollCalls.length;
    plugin.hooks!.onIdle!();

    expect(mockCtx.scrollCalls.length).toBe(scrollCallsBefore);

    plugin.destroy!();
    mockCtx.cleanup();
  });
});

// =============================================================================
// Remeasure Tests (#126)
// =============================================================================

describe("autosize remeasure on late content", () => {
  let mockCtx: ReturnType<typeof createPluginMockContext<TestItem>>;
  let plugin: ReturnType<typeof autosize<TestItem>>;
  let observed: Element[];
  let nextSize: number;
  let forceRenders: number;
  let rebuilds: number;
  // Measurements refresh the size cache through the scoped `invalidate`, data
  // changes through the full `rebuild`. Most assertions here only care that
  // the cache was refreshed at all, so count both.
  let invalidations: number[][];
  let refreshes: number;
  let deliverBatch: (entries: ResizeObserverEntry[]) => void;

  const entry = (target: Element, blockSize: number): ResizeObserverEntry =>
    ({
      target,
      borderBoxSize: [{ blockSize, inlineSize: 300 } as ResizeObserverSize],
      contentBoxSize: [{ blockSize, inlineSize: 300 } as ResizeObserverSize],
      contentRect: {} as DOMRectReadOnly,
      devicePixelContentBoxSize: [],
    }) as ResizeObserverEntry;

  const installObserver = (fires: boolean): void => {
    (global as any).ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        // A real ResizeObserver delivers several entries in one callback;
        // `observe` here fires one at a time, so keep a handle for the tests
        // that need a genuine batch.
        deliverBatch = (entries: ResizeObserverEntry[]): void => {
          cb(entries, this as unknown as ResizeObserver);
        };
      }
      observe(el: Element): void {
        observed.push(el);
        if (fires) this.callback([entry(el, nextSize)], this as unknown as ResizeObserver);
      }
      unobserve(): void {}
      disconnect(): void {}
    };
  };

  const renderItem = (index: number, withImage = true): { el: HTMLElement; img: HTMLImageElement } => {
    const el = document.createElement("div");
    el.setAttribute("data-index", String(index));
    const img = document.createElement("img");
    if (withImage) el.appendChild(img);
    mockCtx.dom.content.appendChild(el);
    return { el, img };
  };

  const commit = (...indices: number[]): void => {
    const state = mockCtx.engineState;
    state.visibleCount = indices.length;
    indices.forEach((idx, i) => { state.visibleIndices[i] = idx; });
    plugin.hooks!.onCommit!(state);
  };

  const method = <F extends Function>(name: string): F => mockCtx.methods.get(name) as F;

  beforeEach(() => {
    mockCtx = createPluginMockContext(createTestItems(10), { itemSize: 50 });
    observed = [];
    nextSize = 80;
    forceRenders = 0;
    rebuilds = 0;
    invalidations = [];
    refreshes = 0;
    installObserver(true);
    plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);
    // Stand in for the pipeline: a forced render commits the visible range.
    mockCtx.ctx.render.force = () => {
      forceRenders++;
      plugin.hooks!.onCommit!(mockCtx.engineState);
    };
    mockCtx.ctx.sizes.rebuild = () => { rebuilds++; refreshes++; };
    mockCtx.ctx.sizes.cache.invalidate = (lo: number, hi = lo) => {
      invalidations.push([lo, hi]);
      refreshes++;
    };
  });

  afterEach(() => {
    plugin.destroy!();
    mockCtx.cleanup();
  });

  it("an image error inside a measured item re-observes it and pins the new size", () => {
    const { el, img } = renderItem(0);
    commit(0);
    expect(el.style.height).toBe("80px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);

    nextSize = 140;
    forceRenders = 0;
    img.dispatchEvent(new Event("error"));

    expect(forceRenders).toBeGreaterThanOrEqual(1);
    expect(observed.filter((o) => o === el)).toHaveLength(2);
    expect(el.style.height).toBe("140px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
    expect(method<() => number>("getMeasuredCount")()).toBe(1);
  });

  it("an image load inside a measured item triggers a remeasure", () => {
    const { el, img } = renderItem(0);
    commit(0);

    nextSize = 200;
    img.dispatchEvent(new Event("load"));

    expect(el.style.height).toBe("200px");
  });

  it("a remeasure corrects the scroll position by the delta from the previous measurement", () => {
    // Mock cache uses 50px items: scrollPosition 100 puts index 2 first.
    mockCtx.engineState.scrollPosition = 100;
    const { el, img } = renderItem(0);
    commit(0);
    // First measurement: 80 vs estimate 50 → +30
    expect(mockCtx.engineState.scrollPosition).toBe(130);

    nextSize = 120;
    img.dispatchEvent(new Event("error"));
    // Remeasure: 120 vs previous measurement 80 → +40, not 120 - 50
    expect(mockCtx.engineState.scrollPosition).toBe(170);
    expect(el.style.height).toBe("120px");
  });

  it("a remeasure with an unchanged size does not refresh the cache", () => {
    const { el, img } = renderItem(0);
    commit(0);
    expect(refreshes).toBe(1);

    img.dispatchEvent(new Event("error"));

    expect(refreshes).toBe(1);
    expect(el.style.height).toBe("80px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
  });

  it("a measurement batch invalidates only the measured range", () => {
    renderItem(3, false);
    commit(3);

    // Scoped to the row that actually changed — never a full rebuild, whose
    // cost would track the item count rather than the batch size.
    expect(rebuilds).toBe(0);
    expect(invalidations).toEqual([[3, 3]]);
  });

  it("a measurement batch spans the lowest and highest changed index", () => {
    installObserver(false);
    plugin.destroy!();
    plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const els = [7, 1, 4].map((i) => renderItem(i, false).el);
    commit(7, 1, 4);
    expect(invalidations).toEqual([]);

    deliverBatch(els.map((el) => entry(el, 90)));

    // One scoped invalidation for the whole batch, covering 1 through 7.
    expect(rebuilds).toBe(0);
    expect(invalidations).toEqual([[1, 7]]);
  });

  it("falls back to a full rebuild when a layout plugin remapped the cache", () => {
    // groups() and grid() key the size cache by layout index and hook
    // `rebuild` to map into it, so a data index would name the wrong rows.
    mockCtx.methods.set("_setSizeCacheBase", () => {});

    renderItem(3, false);
    commit(3);

    expect(invalidations).toEqual([]);
    expect(rebuilds).toBe(1);
  });

  it("setMeasuredSize invalidates the item it records", () => {
    method<(i: number, size: number) => void>("setMeasuredSize")(6, 95);

    expect(rebuilds).toBe(0);
    expect(invalidations).toEqual([[6, 6]]);
  });

  it("media events on unmeasured items are ignored", () => {
    installObserver(false);
    plugin.destroy!();
    plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);
    mockCtx.ctx.render.force = () => { forceRenders++; };

    const { img } = renderItem(0);
    commit(0);
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(false);

    img.dispatchEvent(new Event("error"));
    expect(forceRenders).toBe(0);
  });

  it("measures the border box when the entry has no borderBoxSize", () => {
    installObserver(false);
    plugin.destroy!();
    plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);

    const { el } = renderItem(0, false);
    el.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, left: 0, bottom: 120, right: 300,
      width: 300, height: 120, toJSON: () => ({}),
    }) as DOMRect;
    commit(0);
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(false);

    // contentRect is a different, smaller box. The measurement must not use it.
    deliverBatch([{
      target: el,
      contentRect: {
        width: 300, height: 40, top: 0, left: 0, bottom: 40, right: 300,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRectReadOnly,
    // Via unknown: the stub carries only the two fields the plugin reads, not
    // the box-size arrays a real entry has, so the direct cast is rejected.
    } as unknown as ResizeObserverEntry]);

    expect(el.style.height).toBe("120px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
  });

  it("media events outside the list items are ignored", () => {
    renderItem(0);
    commit(0);
    forceRenders = 0;
    mockCtx.dom.content.dispatchEvent(new Event("error"));
    expect(forceRenders).toBe(0);
  });

  it("media listeners are removed on destroy", () => {
    const { img } = renderItem(0);
    commit(0);

    mockCtx.destroyHandlers.forEach((h) => h());
    plugin.destroy!();
    forceRenders = 0;
    nextSize = 140;
    img.dispatchEvent(new Event("error"));
    expect(forceRenders).toBe(0);
  });

  it("remeasure(index) re-observes the item and pins the new size", () => {
    const { el } = renderItem(0, false);
    commit(0);
    expect(el.style.height).toBe("80px");

    nextSize = 120;
    forceRenders = 0;
    method<(i?: number) => void>("remeasure")(0);

    expect(forceRenders).toBeGreaterThanOrEqual(1);
    expect(observed.filter((o) => o === el)).toHaveLength(2);
    expect(el.style.height).toBe("120px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
  });

  it("remeasure(index) ignores items that were never measured", () => {
    renderItem(0, false);
    method<(i?: number) => void>("remeasure")(5);
    expect(forceRenders).toBe(0);
  });

  it("remeasure() drops every measurement and measures again as items render", () => {
    const a = renderItem(0, false).el;
    const b = renderItem(1, false).el;
    commit(0, 1);
    expect(method<() => number>("getMeasuredCount")()).toBe(2);

    nextSize = 100;
    method<(i?: number) => void>("remeasure")();

    expect(refreshes).toBeGreaterThanOrEqual(2);
    expect(a.style.height).toBe("100px");
    expect(b.style.height).toBe("100px");
    expect(method<() => number>("getMeasuredCount")()).toBe(2);
  });

  it("manual and media requests share the pending queue until measurements arrive", () => {
    const a = renderItem(0);
    const b = renderItem(1, false);
    commit(0, 1);
    mockCtx.ctx.render.force = () => { forceRenders++; };
    a.img.dispatchEvent(new Event("load"));
    method<(i?: number) => void>("remeasure")(1);
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(false);
    expect(method<(i: number) => boolean>("isMeasured")(1)).toBe(false);
    expect(method<() => number>("getMeasuredCount")()).toBe(2);

    nextSize = 120;
    commit(0, 1);
    expect(a.el.style.height).toBe("120px");
    expect(b.el.style.height).toBe("120px");
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
    expect(method<(i: number) => boolean>("isMeasured")(1)).toBe(true);
  });

  it("remeasure all clears pending requests and invalidates offscreen measurements", () => {
    renderItem(0);
    renderItem(1, false);
    commit(0, 1);
    mockCtx.ctx.render.force = () => { forceRenders++; };
    method<(i?: number) => void>("remeasure")(1);
    expect(method<(i: number) => boolean>("isMeasured")(1)).toBe(false);

    method<(i?: number) => void>("remeasure")();
    expect(method<() => number>("getMeasuredCount")()).toBe(0);
    nextSize = 110;
    commit(0);
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
    expect(method<(i: number) => boolean>("isMeasured")(1)).toBe(false);
    expect(method<() => number>("getMeasuredCount")()).toBe(1);

    // A supplied measurement must not remain invalidated by an old pending request.
    method<(i: number, size: number) => void>("setMeasuredSize")(1, 95);
    expect(method<(i: number) => boolean>("isMeasured")(1)).toBe(true);
  });

  it("unknown indices leave measured items and rendering unchanged", () => {
    renderItem(0, false);
    commit(0);
    forceRenders = 0;
    for (const index of [-1, 10, 999, 0.5, NaN]) {
      method<(i?: number) => void>("remeasure")(index);
    }
    expect(forceRenders).toBe(0);
    expect(method<() => number>("getMeasuredCount")()).toBe(1);
    expect(method<(i: number) => boolean>("isMeasured")(0)).toBe(true);
  });

});

// A scroll-mode switch rebuilds the list with the same plugin instances, so
// for a moment autosize is installed on two lists. The old list's teardown
// used to disconnect the shared observer, clear the measurements and null
// the context -- the new list's autosize was dead: every row that scrolled
// into view got the estimate (160 px against 590 px of content on the social
// feed). Same class as #292-#294.
describe("autosize — reinstalled on a new list before the old one is destroyed", () => {
  const makeCtx = () => createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerWidth: 300,
      containerHeight: 500,
    });

  it("keeps measuring for the new list after the old list's teardown", () => {
    const plugin = autosize<TestItem>();
    const oldCtx = makeCtx();
    const newCtx = makeCtx();
    plugin.setup!(oldCtx.ctx);
    plugin.setup!(newCtx.ctx);

    // The old list goes away, as rebuild() destroys it after the swap.
    for (const h of oldCtx.destroyHandlers) h();
    plugin.destroy!();

    // A commit on the new list observes its rows; the mock observer measures
    // synchronously. Without the fix, observer is null and nothing measures.
    const rows = [0, 1, 2].map((i) => { const el = document.createElement("div"); el.setAttribute("data-index", String(i)); newCtx.dom.content.appendChild(el); return el; });
    newCtx.ctx.dom.renderedElement = (idx: number) => rows[idx] ?? null;
    const state = newCtx.engineState;
    state.visibleCount = 3;
    state.visibleIndices[0] = 0; state.visibleIndices[1] = 1; state.visibleIndices[2] = 2;
    plugin.hooks!.onCommit!(state);
    const isMeasured = newCtx.methods.get("isMeasured") as (i: number) => boolean;
    expect(isMeasured(0)).toBe(true);
    expect(isMeasured(2)).toBe(true);
    const count = newCtx.methods.get("getMeasuredCount") as () => number;
    expect(count()).toBe(3);

    // Destroying the new list, the last install, clears everything.
    for (const h of newCtx.destroyHandlers) h();
    plugin.destroy!();
    expect(count()).toBe(0);
    oldCtx.cleanup();
    newCtx.cleanup();
  });
});

describe("autosize — custom & native thumb drag (#596)", () => {
  const createControllableRO = () => {
    let roCallback: ResizeObserverCallback | null = null;
    class ControllableRO {
      constructor(cb: ResizeObserverCallback) { roCallback = cb; }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    const triggerMeasurement = (el: HTMLElement, size: number): void => {
      roCallback!(
        [{
          target: el,
          contentRect: { width: size, height: size, top: 0, left: 0, bottom: size, right: size, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly,
          borderBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          contentBoxSize: [{ blockSize: size, inlineSize: size } as ResizeObserverSize],
          devicePixelContentBoxSize: [],
        } as ResizeObserverEntry],
        null as unknown as ResizeObserver,
      );
    };
    (global as any).ResizeObserver = ControllableRO;
    return { triggerMeasurement };
  };

  const addElement = (content: HTMLElement, index: number): HTMLElement => {
    const el = document.createElement("div");
    el.setAttribute("data-index", String(index));
    content.appendChild(el);
    return el;
  };

  const setupDrag = () => {
    const { triggerMeasurement } = createControllableRO();
    const mockCtx = createPluginMockContext(createTestItems(20), {
      itemSize: 50,
      containerHeight: 300,
    });
    const published: number[] = [];
    mockCtx.ctx.render.contentSize = (size: number) => {
      published.push(size);
      mockCtx.dom.content.style.height = `${size}px`;
    };
    const shifts: number[] = [];
    mockCtx.ctx.scroll.getPixelEquivalent = () => mockCtx.engineState.scrollPosition;
    mockCtx.ctx.scroll.shiftBy = (delta: number) => {
      shifts.push(delta);
      mockCtx.engineState.scrollPosition += delta;
    };
    let scrollToIndex: ((index: number, align: string, behavior?: string) => void) | null = null;
    mockCtx.ctx.scroll.setToIndexFn = (fn) => { scrollToIndex = fn; };

    const track = document.createElement("div");
    track.className = "vlist-scrollbar";
    const thumb = document.createElement("div");
    thumb.className = "vlist-scrollbar__thumb";
    track.appendChild(thumb);
    mockCtx.dom.root.appendChild(track);

    const plugin = autosize<TestItem>();
    plugin.setup!(mockCtx.ctx);
    const teardown = (): void => {
      for (const h of mockCtx.destroyHandlers) h();
      plugin.destroy!();
      mockCtx.cleanup();
    };
    return { mockCtx, plugin, triggerMeasurement, published, shifts, track, thumb, scrollToIndex: () => scrollToIndex!, teardown };
  };

  it("publishes content height immediately during a custom thumb drag mid-list (catches dropping || customThumb)", () => {
    const { mockCtx, plugin, triggerMeasurement, published, track, teardown } = setupDrag();
    const state = mockCtx.engineState;
    state.scrollDirection = 1;
    state.scrollPosition = 150;
    state.totalItems = 20;
    state.prevRangeEnd = 8; // not near end
    state.visibleCount = 1;
    state.visibleIndices[0] = 5;

    const el = addElement(mockCtx.dom.content, 5);
    plugin.hooks!.onCommit!(state);

    track.classList.add("vlist-scrollbar--dragging");
    published.length = 0;
    triggerMeasurement(el, 120);

    expect(published).toEqual([1070]);

    teardown();
  });

  it("does not call snapToEnd from ResizeObserver while custom thumb is dragging at end (catches dropping && !customThumb)", () => {
    const { mockCtx, plugin, triggerMeasurement, published, track, teardown } = setupDrag();
    const state = mockCtx.engineState;
    state.containerSize = 300;
    state.scrollDirection = 1;
    state.scrollPosition = 700; // at end (1000 - 300)
    state.totalItems = 20;
    state.prevRangeEnd = 19;
    state.visibleCount = 1;
    state.visibleIndices[0] = 18;

    const el = addElement(mockCtx.dom.content, 18);
    plugin.hooks!.onCommit!(state);

    // Match real prefix-sum cache: total stays 1000 until refreshSizes/invalidate runs
    let cachedTotal = 1000;
    mockCtx.ctx.sizes.cache.getTotalSize = () => cachedTotal;
    mockCtx.ctx.sizes.cache.invalidate = () => { cachedTotal = 1070; };

    track.classList.add("vlist-scrollbar--dragging");
    published.length = 0;
    mockCtx.scrollCalls.length = 0;
    triggerMeasurement(el, 120);

    expect(published).toEqual([1070]);
    expect(mockCtx.scrollCalls).toEqual([]);

    teardown();
  });

  it("clears pinnedToEnd on custom scrollbar pointerdown and native gutter pointerdown", () => {
    for (const kind of ["custom", "native"] as const) {
      const { mockCtx, plugin, triggerMeasurement, thumb, scrollToIndex, teardown } = setupDrag();
      const state = mockCtx.engineState;
      state.scrollDirection = 0;
      state.scrollPosition = 150;
      state.totalItems = 20;
      state.prevRangeEnd = 8;
      state.visibleCount = 1;
      state.visibleIndices[0] = 5;

      const el = addElement(mockCtx.dom.content, 5);
      plugin.hooks!.onCommit!(state);

      // Arm pinnedToEnd via scrollToIndex(last, "end"), then simulate dragging away to 150
      scrollToIndex()(19, "end");
      state.scrollPosition = 150;
      mockCtx.scrollCalls.length = 0;

      if (kind === "custom") {
        thumb.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
      } else {
        Object.defineProperty(mockCtx.dom.viewport, "clientWidth", { value: 300, configurable: true });
        const ev = new PointerEvent("pointerdown", { button: 0, bubbles: true });
        Object.defineProperty(ev, "offsetX", { value: 305 });
        mockCtx.dom.viewport.dispatchEvent(ev);
      }

      // Now a measurement mid-list must NOT snap back to the end
      triggerMeasurement(el, 120);
      expect(mockCtx.scrollCalls).toEqual([]);

      teardown();
    }
  });

  it("keeps native thumb drag unchanged from base (shiftBy anchors above-viewport rows and onIdle flushes deferred height)", () => {
    const { mockCtx, plugin, triggerMeasurement, published, shifts, teardown } = setupDrag();
    const state = mockCtx.engineState;
    mockCtx.dom.content.style.height = "1000px";
    state.scrollDirection = 1;
    state.scrollPosition = 200; // firstVisible = 4
    state.totalItems = 20;
    state.prevRangeEnd = 10;
    state.visibleCount = 2;
    state.visibleIndices[0] = 2; // above viewport
    state.visibleIndices[1] = 5; // inside viewport

    const elAbove = addElement(mockCtx.dom.content, 2);
    const elInside = addElement(mockCtx.dom.content, 5);
    plugin.hooks!.onCommit!(state);

    // Hold native thumb (pointerdown on viewport gutter)
    Object.defineProperty(mockCtx.dom.viewport, "clientWidth", { value: 300, configurable: true });
    const down = new PointerEvent("pointerdown", { button: 0, bubbles: true });
    Object.defineProperty(down, "offsetX", { value: 305 });
    mockCtx.dom.viewport.dispatchEvent(down);

    published.length = 0;
    shifts.length = 0;

    // Row above viewport grows by +150px: shiftBy must still run (anchoring)
    triggerMeasurement(elAbove, 200);
    expect(shifts).toEqual([150]);

    // Row inside viewport grows while scrolling mid-list: deferred until onIdle
    triggerMeasurement(elInside, 100);
    expect(published).toEqual([]);

    // Even if pointerup was lost, onIdle still flushes the deferred height (same as base)
    plugin.hooks!.onIdle!();
    expect(published).toEqual([1200]);

    teardown();
  });

  it("anchors a row above the viewport during a custom thumb drag (fails if shiftBy is skipped)", () => {
    const { mockCtx, plugin, triggerMeasurement, shifts, track, teardown } = setupDrag();
    const state = mockCtx.engineState;
    state.scrollDirection = 1;
    state.scrollPosition = 150; // firstVisible = 3
    state.totalItems = 20;
    state.prevRangeEnd = 8;
    state.visibleCount = 1;
    state.visibleIndices[0] = 2;

    const el = addElement(mockCtx.dom.content, 2);
    plugin.hooks!.onCommit!(state);

    track.classList.add("vlist-scrollbar--dragging");
    shifts.length = 0;
    triggerMeasurement(el, 120); // +70 px above the viewport

    expect(shifts).toEqual([70]);
    expect(mockCtx.engineState.scrollPosition).toBe(220);

    teardown();
  });

  it("stays at the end when a row above shrinks by the same amount a visible row grows", () => {
    const { mockCtx, plugin, triggerMeasurement, track, teardown } = setupDrag();
    const state = mockCtx.engineState;
    state.containerSize = 300;
    state.scrollDirection = 1;
    state.scrollPosition = 700; // at end (1000 - 300)
    state.totalItems = 20;
    state.prevRangeEnd = 19;
    state.visibleCount = 2;
    state.visibleIndices[0] = 10; // above firstVisible (14)
    state.visibleIndices[1] = 18;

    const elAbove = addElement(mockCtx.dom.content, 10);
    const elInside = addElement(mockCtx.dom.content, 18);
    plugin.hooks!.onCommit!(state);

    track.classList.add("vlist-scrollbar--dragging");
    mockCtx.scrollCalls.length = 0;
    triggerMeasurement(elAbove, 30); // -20 above the viewport
    triggerMeasurement(elInside, 70); // +20 inside; total unchanged

    expect(mockCtx.engineState.scrollPosition).toBe(700);

    teardown();
  });
});
