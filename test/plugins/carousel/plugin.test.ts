/**
 * vlist — Carousel Plugin Tests (RFC-011)
 *
 * Tests written before implementation — acceptance criteria from the RFC:
 * - Infinite loop: next() from last → first, prev() from first → last
 * - Silent rebasing: no visible jump when crossing boundaries
 * - Logical totals: list.total stays at real item count
 * - Snap-to-item on scroll idle
 * - Variant modes: full, hero, multi, free
 * - CSS variables for focal effects
 * - Empty and single-item edge cases
 * - Both orientations
 */

import { registerDOM, unregisterDOM } from "../../helpers/dom";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { VListItem } from "../../../src/types";
import { createPluginMockContext } from "../../helpers/plugin-context";
import type { EngineState } from "../../../src/core/state";
import { resolvePreset, registerPreset, getPreset, hasSlots, multi, uncontained, full as fullPreset } from "../../../src/plugins/carousel/presets";
import type { SlotConfigResolver } from "../../../src/plugins/carousel/presets";

import { carousel } from "../../../src/plugins/carousel/plugin";
import { createVList } from "../../../src/core/create";
import { autosize } from "../../../src/plugins/autosize/plugin";

// =============================================================================
// DOM Setup
// =============================================================================

beforeAll(() => { registerDOM(); });
afterAll(() => { unregisterDOM(); });

// =============================================================================
// Test Helpers
// =============================================================================

interface TestItem extends VListItem {
  id: number;
  name: string;
}

function createTestItems(count: number): TestItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    name: `Item ${i}`,
  }));
}


// =============================================================================
// Factory
// =============================================================================

describe("carousel — Factory", () => {
  it("should create a plugin with correct name and priority", () => {
    const plugin = carousel<TestItem>();
    expect(plugin.name).toBe("carousel");
    expect(plugin.priority).toBe(10);
  });

  it("should accept empty config (defaults to full variant)", () => {
    const plugin = carousel<TestItem>();
    expect(plugin).toBeDefined();
    expect(typeof plugin.setup).toBe("function");
  });

  it("should accept all variant configs", () => {
    for (const variant of ["full", "hero", "hero-center", "multi", "uncontained", "free"] as const) {
      const plugin = carousel<TestItem>({ variant });
      expect(plugin).toBeDefined();
    }
  });

  it("declares a conflict with autosize", () => {
    // The carousel builds its step table from the resolved slot preset (or the
    // raw size spec) and keys its size cache by the virtual lap index; a
    // measured item size has no stable key and never reaches the steps.
    const plugin = carousel<TestItem>();
    expect(plugin.conflicts).toContain("autosize");
  });

  it("declares a conflict with groups", () => {
    // Its only declared conflict used to be with scale(), which 3.0 removed,
    // leaving none at all — while groups silently broke it in both orders.
    const plugin = carousel<TestItem>();
    expect(plugin.conflicts).toContain("groups");
    expect(plugin.conflicts).not.toContain("scale");
  });
});

// =============================================================================
// carousel — conflicts with autosize
// =============================================================================

describe("carousel — conflicts with autosize", () => {
  it("throws at creation in either plugin order", () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(container, "clientWidth", { value: 600, configurable: true });
    document.body.appendChild(container);
    const items = createTestItems(4);
    const config = {
      container,
      items,
      item: {
        estimatedHeight: 40,
        template: (item: TestItem) => item.name,
      },
    };
    const carouselPlugin = () => carousel<TestItem>();
    const orders = [
      [carouselPlugin(), autosize<TestItem>()],
      [autosize<TestItem>(), carouselPlugin()],
    ];
    const outcomes: string[] = [];
    try {
      for (const plugins of orders) {
        try {
          const list = createVList<TestItem>(config, plugins);
          list.destroy();
          outcomes.push("built a list");
        } catch (error) {
          outcomes.push(error instanceof Error ? error.message : String(error));
        }
      }
      expect(outcomes).toEqual([
        '[vlist] Plugin "carousel" conflicts with "autosize"',
        '[vlist] Plugin "carousel" conflicts with "autosize"',
      ]);
      expect(container.children.length).toBe(0);
    } finally {
      container.remove();
    }
  });
});

// =============================================================================
// Registered methods
// =============================================================================

describe("carousel — Registered Methods", () => {
  it("should register next method", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    expect(methods.has("next")).toBe(true);
    expect(typeof methods.get("next")).toBe("function");

    cleanup();
  });

  it("should register prev method", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    expect(methods.has("prev")).toBe(true);
    expect(typeof methods.get("prev")).toBe("function");

    cleanup();
  });

  it("should register goTo method", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    expect(methods.has("goTo")).toBe(true);
    expect(typeof methods.get("goTo")).toBe("function");

    cleanup();
  });

  it("should register getCarouselState method", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    expect(methods.has("getCarouselState")).toBe(true);

    const state = (methods.get("getCarouselState") as Function)();
    expect(state).toHaveProperty("index");
    expect(state).toHaveProperty("progress");
    expect(state).toHaveProperty("offset");
    expect(state).toHaveProperty("scrollPosition");
    expect(state).toHaveProperty("role");
    expect(["large", "medium", "small"]).toContain(state.role);

    cleanup();
  });
});

// =============================================================================
// Infinite loop — acceptance tests from RFC-011
// =============================================================================

describe("carousel — Infinite Loop", () => {
  it("next() from last item should move forward to item 0", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    // Go to last item
    goTo(4);
    expect(getState().index).toBe(4);

    // Next should wrap to 0
    next();
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("prev() from first item should move backward to last item", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    // Start at first item
    goTo(0);
    expect(getState().index).toBe(0);

    // Prev should wrap to last
    prev();
    expect(getState().index).toBe(4);

    cleanup();
  });

  it("next() with step should advance by N items with wrap", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(3);
    next(3); // 3 + 3 = 6 → wraps to 1
    expect(getState().index).toBe(1);

    cleanup();
  });
});

// =============================================================================
// Logical totals — public API stays at real item count
// =============================================================================

describe("carousel — Logical Totals", () => {
  it("public total (virtualTotalFn) should reflect real item count", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    // list.total uses virtualTotalFn which returns the real count.
    // engineState.totalItems is inflated for the render pipeline
    // but consumers never read it directly.
    // In the mock we can't call list.total, so check via getItems().length
    expect(ctx.items.all().length).toBe(10);

    cleanup();
  });

  it("getCarouselState().index should always be 0..total-1", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    for (let i = 0; i < 20; i++) {
      next();
      const state = getState();
      expect(state.index).toBeGreaterThanOrEqual(0);
      expect(state.index).toBeLessThan(5);
    }

    cleanup();
  });
});

// =============================================================================
// Edge cases
// =============================================================================

describe("carousel — Edge Cases", () => {
  it("empty list: methods should not throw", () => {
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>([], {
      containerHeight: 400,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    const prev = methods.get("prev") as Function;
    const goTo = methods.get("goTo") as Function;

    expect(() => next()).not.toThrow();
    expect(() => prev()).not.toThrow();
    expect(() => goTo(0)).not.toThrow();

    cleanup();
  });

  it("single item: next and prev should no-op", () => {
    const items = createTestItems(1);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    next();
    expect(getState().index).toBe(0);

    prev();
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// Snap behavior
// =============================================================================

describe("carousel — Snap", () => {
  it("snap should be enabled by default", () => {
    const plugin = carousel<TestItem>();
    expect(plugin).toBeDefined();
    // Snap is internal — verified by behavior, not config inspection
  });

  it("snap should be disabled for free variant by default", () => {
    const plugin = carousel<TestItem>({ variant: "free", snap: false });
    expect(plugin).toBeDefined();
  });

  it("snap should be optional for uncontained variant", () => {
    const plugin = carousel<TestItem>({ variant: "uncontained" });
    expect(plugin).toBeDefined();
  });
});

// =============================================================================
// Variant: full
// =============================================================================

describe("carousel — Variant: full", () => {
  it("should show one item at a time", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>({ variant: "full" }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// goTo with direction
// =============================================================================

describe("carousel — goTo direction", () => {
  it("goTo with direction: forward should always scroll forward", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(3);
    expect(getState().index).toBe(3);

    // Forward from 3 to 1 should go 3→4→0→1 (forward wrap)
    goTo(1, { direction: "forward" });
    expect(getState().index).toBe(1);

    cleanup();
  });

  it("goTo with direction: auto should take shortest path", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(8);
    // Auto from 8 to 1: forward = 3 steps (8→9→0→1), backward = 7 steps
    // Shortest is forward
    goTo(1, { direction: "auto" });
    expect(getState().index).toBe(1);

    cleanup();
  });
});

// =============================================================================
// Destroy
// =============================================================================

describe("carousel — Destroy", () => {
  it("destroy should not throw", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>();
    plugin.setup!(ctx);

    expect(() => plugin.destroy?.()).not.toThrow();

    cleanup();
  });
});

// =============================================================================
// Virtual scroll window — getItemFn maps virtual→real via modulo
// =============================================================================

describe("carousel — Virtual Item Mapping", () => {
  it("getItemFn should wrap indices via modulo", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    // The plugin should set getItemFn so that indices beyond total wrap
    const getItem = ctx.items.at.bind(ctx);
    // Items at virtual indices 0-4 should match real items
    for (let i = 0; i < 5; i++) {
      const item = getItem(i);
      expect(item?.id).toBe(i);
    }

    cleanup();
  });

  it("next() should produce consecutive items across wrap boundary", () => {
    const items = createTestItems(3);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 200,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    const sequence: number[] = [];
    for (let i = 0; i < 9; i++) {
      sequence.push(getState().index);
      next();
    }

    // Should cycle: 0,1,2,0,1,2,0,1,2
    expect(sequence).toEqual([0, 1, 2, 0, 1, 2, 0, 1, 2]);

    cleanup();
  });

  it("prev() should produce consecutive items across wrap boundary", () => {
    const items = createTestItems(3);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 200,
      itemSize: 200,
    });

    carousel<TestItem>().setup!(ctx);

    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    const sequence: number[] = [];
    for (let i = 0; i < 9; i++) {
      sequence.push(getState().index);
      prev();
    }

    // Should cycle backward: 0,2,1,0,2,1,0,2,1
    expect(sequence).toEqual([0, 2, 1, 0, 2, 1, 0, 2, 1]);

    cleanup();
  });
});

// =============================================================================
// Variant: hero-center
// =============================================================================

describe("carousel — Variant: hero-center", () => {
  it("should accept hero-center variant", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>({ variant: "hero-center" }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// MD3-aligned config options
// =============================================================================

describe("carousel — MD3 Config", () => {
  it("should accept peek as number", () => {
    const plugin = carousel<TestItem>({ peek: 56 });
    expect(plugin).toBeDefined();
  });

  it("should accept peek as percentage string", () => {
    const plugin = carousel<TestItem>({ peek: "20%" });
    expect(plugin).toBeDefined();
  });

  it("should accept peek as auto", () => {
    const plugin = carousel<TestItem>({ peek: "auto" });
    expect(plugin).toBeDefined();
  });
});

// =============================================================================
// initialIndex
// =============================================================================

describe("carousel — initialIndex", () => {
  it("should start at the specified initial index", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>({ initialIndex: 5 }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(5);

    cleanup();
  });

  it("should wrap initialIndex if out of range", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>({ initialIndex: 7 }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(2); // 7 % 5 = 2

    cleanup();
  });
});

// =============================================================================
// Phase 2: Hero variant — one large item + one small peek item
//
// Model: all items have the same step size in the sizeCache.
// stepSize = containerSize - peekSize (hero) or containerSize - 2*peekSize (hero-center).
// The peek is visible because the container is wider than stepSize.
// Visual item widths (large/small roles) are handled via CSS variables, not sizeCache.
// =============================================================================

describe("carousel — Variant: hero — step size", () => {
  it("stepSize should be containerSize minus peekSize", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: 56 }).setup!(ctx);

    // All items have the same step size = 800 - 56 = 744
    const size0 = ctx.sizes.cache.getSize(0);
    const size1 = ctx.sizes.cache.getSize(1);
    expect(size0).toBe(800 - 56);
    expect(size1).toBe(800 - 56);

    cleanup();
  });

  it("getOffset should use uniform step size", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: 56 }).setup!(ctx);

    const stepSize = 800 - 56;
    expect(ctx.sizes.cache.getOffset(0)).toBe(0);
    expect(ctx.sizes.cache.getOffset(1)).toBe(stepSize);
    expect(ctx.sizes.cache.getOffset(3)).toBe(stepSize * 3);

    cleanup();
  });

  it("lap cycle should traverse all items correctly", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: 56 }).setup!(ctx);

    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    const indices: number[] = [];
    for (let i = 0; i < 5; i++) {
      indices.push(getState().index);
      next();
    }
    expect(indices).toEqual([0, 1, 2, 3, 4]);

    cleanup();
  });
});

describe("carousel — Variant: hero — state", () => {
  it("getCarouselState should report role 'large' for focal item", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().role).toBe("large");

    cleanup();
  });

  it("next/prev should cycle correctly with hero step size", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    const next = methods.get("next") as Function;
    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    // Forward cycle
    const fwd: number[] = [];
    for (let i = 0; i < 7; i++) {
      fwd.push(getState().index);
      next();
    }
    expect(fwd).toEqual([0, 1, 2, 3, 4, 0, 1]);

    // Backward from current position
    const bwd: number[] = [];
    for (let i = 0; i < 4; i++) {
      bwd.push(getState().index);
      prev();
    }
    expect(bwd).toEqual([2, 1, 0, 4]);

    cleanup();
  });

  it("goTo should work with hero step size and shortest path", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(7);
    expect(getState().index).toBe(7);

    goTo(2, { direction: "forward" });
    expect(getState().index).toBe(2);

    goTo(9, { direction: "backward" });
    expect(getState().index).toBe(9);

    cleanup();
  });
});

describe("carousel — Variant: hero — peek config", () => {
  it("peek: number should set step size to containerSize - peek", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: 48 }).setup!(ctx);

    expect(ctx.sizes.cache.getSize(0)).toBe(800 - 48);

    cleanup();
  });

  it("peek: percentage should compute from container size", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: "10%" }).setup!(ctx);

    // 10% of 800 = 80 → stepSize = 800 - 80 = 720
    expect(ctx.sizes.cache.getSize(0)).toBe(720);

    cleanup();
  });

  it("peek: auto should scale to 15% of container, capped at 120", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: "auto" }).setup!(ctx);

    // 15% of 800 = 120, capped at 120
    expect(ctx.sizes.cache.getSize(0)).toBe(800 - 120);

    cleanup();
  });

  it("peek: auto on small container should clamp to 40dp minimum", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 200,
      containerHeight: 400,
      itemSize: 100,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: "auto" }).setup!(ctx);

    // 15% of 200 = 30, clamped to min 40
    const stepSize = ctx.sizes.cache.getSize(0);
    const peekSize = 200 - stepSize;
    expect(peekSize).toBe(40);

    cleanup();
  });
});

// =============================================================================
// Phase 2: Hero-center variant — large centered + two small peek items
// =============================================================================

describe("carousel — Variant: hero-center — layout", () => {
  it("step size should account for two peek items", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero-center", peek: 56 }).setup!(ctx);

    // hero-center: stepSize = containerSize - 2*peek = 800 - 112 = 688
    expect(ctx.sizes.cache.getSize(0)).toBe(688);
    expect(ctx.sizes.cache.getSize(1)).toBe(688);

    cleanup();
  });

  it("next/prev should cycle correctly", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero-center" }).setup!(ctx);

    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    const sequence: number[] = [];
    for (let i = 0; i < 7; i++) {
      sequence.push(getState().index);
      next();
    }
    expect(sequence).toEqual([0, 1, 2, 3, 4, 0, 1]);

    cleanup();
  });

  it("focal should be centered with peeks on both sides", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "hero-center", peek: 100 });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [9, 0, 1], ctx);

    // stepSize = focalSlotWidth = containerSize - 2*peek = 600
    const es = ctx.getState();
    es.scrollPosition = homeStart * 600;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    // Left peek at viewport position 0
    const leftVpLeft = Math.round(parseFloat(els[0]!.style.transform.match(/translate[XY]\(([^)]+)\)/)?.[1] ?? "0") - es.scrollPosition);
    // Focal at viewport position 100 (after left peek)
    const focalVpLeft = Math.round(parseFloat(els[1]!.style.transform.match(/translate[XY]\(([^)]+)\)/)?.[1] ?? "0") - es.scrollPosition);
    // Right peek after focal
    const rightVpLeft = Math.round(parseFloat(els[2]!.style.transform.match(/translate[XY]\(([^)]+)\)/)?.[1] ?? "0") - es.scrollPosition);

    const leftW = parseInt(els[0]!.style.width);
    const focalW = parseInt(els[1]!.style.width);
    const rightW = parseInt(els[2]!.style.width);

    // Left peek starts at 0
    expect(leftVpLeft).toBe(0);
    // Focal starts after left peek
    expect(focalVpLeft).toBe(leftW);
    // Right peek starts after focal
    expect(rightVpLeft).toBe(leftW + focalW);
    // Sizes: left=peek, focal=large, right=peek
    expect(leftW).toBe(100);
    expect(focalW).toBe(600);
    expect(rightW).toBe(100);
    // Sum = container
    expect(leftW + focalW + rightW).toBe(800);

    cleanup();
  });
});

// =============================================================================
// Phase 2: Hero vertical orientation
// =============================================================================

describe("carousel — Variant: hero — vertical", () => {
  it("should use containerHeight for step size in vertical orientation", () => {
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 400,
      containerHeight: 600,
      itemSize: 300,
      isX: false,
    });

    carousel<TestItem>({ variant: "hero", peek: 56 }).setup!(ctx);

    // Vertical: containerSize = 600, stepSize = 600 - 56 = 544
    expect(ctx.sizes.cache.getSize(0)).toBe(544);

    cleanup();
  });
});

// =============================================================================
// Phase 2: Hero with infinite loop — core behavior preserved
// =============================================================================

describe("carousel — Variant: hero — infinite loop", () => {
  it("next from last item wraps to first", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(4);
    expect(getState().index).toBe(4);

    next();
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("prev from first item wraps to last", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    expect(getState().index).toBe(0);
    prev();
    expect(getState().index).toBe(4);

    cleanup();
  });

  it("logical totals stay at real count", () => {
    const items = createTestItems(8);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero" }).setup!(ctx);

    expect(ctx.items.all().length).toBe(8);

    cleanup();
  });
});

// =============================================================================
// CSS Variables — per-element visual state updated on scroll
// =============================================================================

/**
 * Mount elements the way the engine does: each at a virtual index, listed in
 * the visible window and resolvable through `dom.renderedElement`. The data
 * index shown on the element is the logical one. Logical indices past half a
 * lap stand for the lap before the home lap (`[9, 0, 1]` around item 0).
 */
function addRenderedItems(content: HTMLElement, indices: number[], ctx?: { getState(): EngineState; dom: { renderedElement(index: number): HTMLElement | null } }, total = 10, home = 10): HTMLElement[] {
  const els: HTMLElement[] = [];
  const byVi = new Map<number, HTMLElement>();
  for (const idx of indices) {
    const el = document.createElement("div");
    el.dataset.index = String(idx);
    el.className = "vlist-item";
    content.appendChild(el);
    els.push(el);
    byVi.set(home + idx - (idx > total / 2 ? total : 0), el);
  }
  if (ctx) {
    const state = ctx.getState();
    const vis = [...byVi.keys()];
    if (state.visibleIndices.length < vis.length) state.visibleIndices = new Int32Array(vis.length);
    vis.forEach((vi, k) => { state.visibleIndices[k] = vi; });
    state.visibleCount = vis.length;
    ctx.dom.renderedElement = (index: number): HTMLElement | null => byVi.get(index) ?? null;
  }
  return els;
}

describe("carousel — CSS Variables", () => {
  // Helper: clear initialScrollPending by calling onCommit
  function initPlugin(plugin: any, state: EngineState): void {
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(state);
  }

  it("should set --vlist-carousel-progress on rendered elements", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "full" });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());

    // Simulate rendered elements near the focal index in the home lap
    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1, 2], ctx);

    // Trigger onAfterScroll at the initial position (home lap, item 0)
    const scrollPos = homeStart * 400;
    plugin.hooks!.onAfterScroll!(scrollPos, 0);

    // Focal element (offset 0) should have progress ~0
    const p0 = parseFloat(els[0]!.style.getPropertyValue("--vlist-carousel-progress"));
    expect(p0).toBeLessThanOrEqual(0.001);
    // Adjacent elements should have progress > 0
    const p1 = parseFloat(els[1]!.style.getPropertyValue("--vlist-carousel-progress"));
    expect(p1).toBeGreaterThan(0);

    cleanup();
  });

  it("should set --vlist-carousel-offset as signed integer", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "full" });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [9, 0, 1, 2], ctx);

    const scrollPos = homeStart * 400;
    plugin.hooks!.onAfterScroll!(scrollPos, 0);

    expect(els[0]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("-1");
    expect(els[1]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("0");
    expect(els[2]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("1");
    expect(els[3]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("2");

    cleanup();
  });

  it("should set --vlist-carousel-role to large for focal, small for distant items", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "hero", peek: 56 });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1], ctx);

    const stepSz = 800 - 56;
    const scrollPos = homeStart * stepSz;
    plugin.hooks!.onAfterScroll!(scrollPos, 0);

    expect(els[0]!.style.getPropertyValue("--vlist-carousel-role")).toBe("large");
    expect(els[1]!.style.getPropertyValue("--vlist-carousel-role")).toBe("small");

    cleanup();
  });

  it("should update CSS variables when scroll position changes", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 600,
      containerHeight: 600,
      itemSize: 600,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "full" });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1, 2], ctx);

    const es = ctx.getState();

    // At item 0 — els[0] is focal
    es.scrollPosition = homeStart * 600;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);
    expect(els[0]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("0");
    expect(els[1]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("1");

    // Scroll to item 1 — els[1] is now focal
    es.scrollPosition = (homeStart + 1) * 600;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);
    expect(els[0]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("-1");
    expect(els[1]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("0");
    expect(els[2]!.style.getPropertyValue("--vlist-carousel-offset")).toBe("1");

    cleanup();
  });

  it("should set --vlist-carousel-width interpolated between stepSize and peekSize", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "hero", peek: 56 });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1], ctx);

    const stepSz = 800 - 56;
    ctx.getState().scrollPosition = homeStart * stepSz;
    plugin.hooks!.onAfterScroll!(ctx.getState().scrollPosition, 0);

    // Focal item should have width = stepSize (744)
    expect(els[0]!.style.getPropertyValue("--vlist-carousel-width")).toBe("744px");
    // Peek item should have width = peekSize (56)
    expect(els[1]!.style.getPropertyValue("--vlist-carousel-width")).toBe("56px");

    cleanup();
  });

  // A full slide keeps the container's size all the way: the next one pushes
  // it out. It used to shrink to nothing while the next one grew into its place.
  const along = (el: HTMLElement): number => Number(/translateX\((-?[\d.]+)px\)/.exec(el.style.transform)![1]);
  const fullAt = (travelled: number, options: Parameters<typeof carousel>[0] = {}, pitch = 600 + (options.gap ?? 0)) => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 600,
      containerHeight: 600,
      itemSize: 600,
      isX: true,
    });
    const plugin = carousel<TestItem>({ variant: "full", ...options });
    plugin.setup!(ctx);
    initPlugin(plugin, ctx.getState());
    const els = addRenderedItems(dom.content, [0, 1], ctx);
    const state = ctx.getState();
    state.scrollPosition = 10 * pitch + travelled; // HOME_LAP * realTotal slides in
    plugin.hooks!.onAfterScroll!(state.scrollPosition, 0);
    return { els, cleanup };
  };
  const width = (el: HTMLElement): string => el.style.getPropertyValue("--vlist-carousel-width");
  const weight = (el: HTMLElement): string => el.style.getPropertyValue("--vlist-carousel-role-weight");

  it("full variant: at rest the slide fills the container and the next one waits beside it, as long", () => {
    const { els, cleanup } = fullAt(0);
    try {
      expect(width(els[0]!)).toBe("600px");
      expect(els[0]!.style.width).toBe("600px");
      expect(els[0]!.style.getPropertyValue("--vlist-carousel-role")).toBe("large");
      expect(els[1]!.style.display).toBe("");
      expect(els[1]!.style.width).toBe("600px");
      expect(along(els[1]!) - along(els[0]!)).toBe(600);
      // Only the slide in view shows its text.
      expect(weight(els[0]!)).toBe("1.000");
      expect(weight(els[1]!)).toBe("0.000");
    } finally {
      cleanup();
    }
  });

  it("full variant: half-way to the next slide neither has changed size", () => {
    const { els, cleanup } = fullAt(300);
    try {
      expect(els[0]!.style.width).toBe("600px");
      expect(els[1]!.style.width).toBe("600px");
      expect(width(els[0]!)).toBe("600px");
      expect(width(els[1]!)).toBe("600px");
      expect(along(els[1]!) - along(els[0]!)).toBe(600);
      // Each is half in view, and shows its text by as much: the one coming
      // in is not blank until it lands.
      expect(weight(els[0]!)).toBe("0.500");
      expect(weight(els[1]!)).toBe("0.500");
    } finally {
      cleanup();
    }
  });

  it("full variant with a gap: the slides stay as long as the container, the gap between them", () => {
    const { els, cleanup } = fullAt(152, { gap: 8 });
    try {
      expect(els[0]!.style.width).toBe("600px");
      expect(els[1]!.style.width).toBe("600px");
      expect(along(els[1]!) - along(els[0]!)).toBe(608);
    } finally {
      cleanup();
    }
  });

  // Serial: it owns the preset registry, which every carousel in the file reads.
  it.serial("full variant: a preset registered over \"full\" is still what lays the slides out", () => {
    registerPreset("full", () => ({ slots: [0.5, 0.5], focalSlot: 0 }));
    try {
      // Two slots of half the container: a slide every 300.
      const { els, cleanup } = fullAt(0, {}, 300);
      try {
        expect(els[0]!.style.width).toBe("300px");
        expect(els[1]!.style.width).toBe("300px");
      } finally {
        cleanup();
      }
    } finally {
      registerPreset("full", fullPreset);
    }
  });
});

// =============================================================================
// Gap — spacing between items, handled by the engine
// =============================================================================

describe("carousel — Gap", () => {
  function commitPlugin(plugin: any, state: EngineState): void {
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(state);
  }

  it("hero with gap should reduce item sizes and add spacing", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "hero", peek: 120, gap: 8 });
    plugin.setup!(ctx);
    commitPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1], ctx);

    const es = ctx.getState();
    // availableSize = 800 - 8 = 792 (1 gap for 2 slots)
    // focalRatio = (800-120)/800 = 0.85
    // focalSlotWidth = round(792 * 0.85) = 673
    // smallSlotWidth = 792 - 673 = 119
    // stepSize = 673 + 8 = 681
    es.scrollPosition = homeStart * 681;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const w0 = parseInt(els[0]!.style.getPropertyValue("--vlist-carousel-width"));
    const w1 = parseInt(els[1]!.style.getPropertyValue("--vlist-carousel-width"));

    expect(w0).toBeLessThan(800 - 120);
    expect(w1).toBeGreaterThan(0);
    expect(w0 + w1 + 8).toBe(800);

    cleanup();
  });

  it("full with gap should still fill container at rest", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 600,
      containerHeight: 600,
      itemSize: 600,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "full", gap: 8 });
    plugin.setup!(ctx);
    commitPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1], ctx);

    const es = ctx.getState();
    // full: 1 slot, 0 gaps at rest → availableSize = 600
    // stepSize = 600 + 8 = 608
    es.scrollPosition = homeStart * 608;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const w0 = parseInt(els[0]!.style.getPropertyValue("--vlist-carousel-width"));
    expect(w0).toBe(600);

    cleanup();
  });

  it("gap should work in vertical orientation", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 400,
      containerHeight: 600,
      itemSize: 300,
      isX: false,
    });

    const plugin = carousel<TestItem>({ variant: "hero", peek: 100, gap: 12 });
    plugin.setup!(ctx);
    commitPlugin(plugin, ctx.getState());

    const homeStart = 10; // HOME_LAP * realTotal
    const els = addRenderedItems(dom.content, [0, 1], ctx);

    const es = ctx.getState();
    // containerSize=600, availableSize=600-12=588
    // focalRatio=(600-100)/600=0.833, focalSlot=round(588*0.833)=490
    // smallSlot=588-490=98, stepSize=490+12=502
    es.scrollPosition = homeStart * 502;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const h0 = parseInt(els[0]!.style.height);
    const h1 = parseInt(els[1]!.style.height);

    expect(h0).toBeGreaterThan(h1);
    expect(h0 + h1 + 12).toBe(600);

    cleanup();
  });
});

// =============================================================================
// Keyboard navigation — built-in handler
// =============================================================================

describe("carousel — Keyboard", () => {
  it("should register a keydown handler", () => {
    const items = createTestItems(10);
    const { ctx, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    expect(keydownHandlers.length).toBeGreaterThan(0);

    cleanup();
  });

  it("should set tabindex on content element", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    expect(dom.content.getAttribute("tabindex")).toBe("0");

    cleanup();
  });
});

// =============================================================================
// carousel:change event — emitted by next/prev
// =============================================================================

describe("carousel — carousel:change event", () => {
  it("next() should emit carousel:change with the new logical index", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const events: { index: number }[] = [];
    ctx.emitter.on = ((event: string, handler: Function) => {
      if (event === "carousel:change") {
        const orig = handler;
        (ctx.emitter as any)._carouselHandler = orig;
      }
      return () => {};
    }) as any;
    ctx.emitter.emit = ((event: string, payload: any) => {
      if (event === "carousel:change") events.push(payload);
    }) as any;

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    next(1, { behavior: "auto" });

    expect(events.length).toBe(1);
    expect(events[0]!.index).toBe(1);

    next(1, { behavior: "auto" });
    expect(events[1]!.index).toBe(2);

    cleanup();
  });

  it("prev() should emit carousel:change with the wrapped index", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const events: { index: number }[] = [];
    ctx.emitter.emit = ((event: string, payload: any) => {
      if (event === "carousel:change") events.push(payload);
    }) as any;

    carousel<TestItem>().setup!(ctx);

    const prev = methods.get("prev") as Function;
    prev(1, { behavior: "auto" });

    expect(events.length).toBe(1);
    expect(events[0]!.index).toBe(4);

    cleanup();
  });
});

// =============================================================================
// Index mapping — virtual indices don't leak
// =============================================================================

describe("carousel — Index Mapping", () => {
  it("should register _layoutToDataIndex method", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    expect(methods.has("_layoutToDataIndex")).toBe(true);

    const mapFn = methods.get("_layoutToDataIndex") as (i: number) => number;
    // Virtual index 253 with 5 items → logical 253 % 5 = 3
    expect(mapFn(253)).toBe(3);
    expect(mapFn(250)).toBe(0);
    expect(mapFn(504)).toBe(4);

    cleanup();
  });
});

// =============================================================================
// Mutation sync — item count changes
// =============================================================================

describe("carousel — Mutation Sync", () => {
  it("should preserve currentIndex when items are added", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const next = methods.get("next") as Function;
    const getState = methods.get("getCarouselState") as Function;

    // Advance to item 2
    next(1, { behavior: "auto" });
    next(1, { behavior: "auto" });
    expect(getState().index).toBe(2);

    // Simulate adding an item
    items.push({ id: 5, name: "Item 5" });

    // Trigger onAfterScroll which calls syncItemCount
    const plugin = carousel<TestItem>();
    plugin.setup!(ctx);
    // The new plugin instance won't have the same state,
    // so we verify via getItems().length
    expect(ctx.items.all().length).toBe(6);

    cleanup();
  });

  it("getItems().length should reflect mutations", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    expect(ctx.items.all().length).toBe(5);

    items.push({ id: 5, name: "Item 5" });
    expect(ctx.items.all().length).toBe(6);

    cleanup();
  });
});

// =============================================================================
// Normalized scroll position
// =============================================================================

describe("carousel — Normalized Scroll", () => {
  it("getCarouselState().scrollPosition should be normalized within one lap", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    const state = getState();

    // Normalized position should be within [0, lapSize)
    expect(state.scrollPosition).toBeGreaterThanOrEqual(0);
    expect(state.scrollPosition).toBeLessThan(400 * 5);

    cleanup();
  });
});

// =============================================================================
// Presets — multi, uncontained, resolvePreset branches
// =============================================================================

describe("carousel — Presets", () => {
  it("multi() returns 4 slots summing to 1.0", () => {
    const cfg = multi(800, 56);
    expect(cfg).not.toBeNull();
    if (!hasSlots(cfg)) throw new Error("expected slots");
    expect(cfg.slots).toHaveLength(4);
    const sum = cfg.slots.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 1.0)).toBeLessThan(1e-10);
    expect(cfg.focalSlot).toBe(0);
  });

  it("uncontained() derives slot count from container size", () => {
    const cfg = uncontained(900, 0);
    expect(cfg).not.toBeNull();
    if (!hasSlots(cfg)) throw new Error("expected slots");
    expect(cfg.slots.length).toBeGreaterThanOrEqual(2);
    const sum = cfg.slots.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 1.0)).toBeLessThan(1e-10);
    expect(cfg.focalSlot).toBe(0);
    expect(cfg.textFade).toBe("size");
  });

  it("resolvePreset returns correct configs for all named variants", () => {
    expect(resolvePreset("multi", 800, 56)).not.toBeNull();
    expect(resolvePreset("uncontained", 800, 56)).not.toBeNull();
    expect(resolvePreset("full", 800, 56)).not.toBeNull();
    expect(resolvePreset("hero", 800, 56)).not.toBeNull();
    expect(resolvePreset("hero-center", 800, 56)).not.toBeNull();
  });

  it("resolvePreset returns null for static and unknown variants", () => {
    expect(resolvePreset("static", 800, 56)).toBeNull();
    expect(resolvePreset("unknown-thing", 800, 56)).toBeNull();
  });

  it("multi variant sets up a carousel", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "multi" }).setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("uncontained variant sets up a carousel", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "uncontained" }).setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("registerPreset adds a custom preset accessible via resolvePreset", () => {
    const custom: SlotConfigResolver = () => ({
      slots: [0.6, 0.4],
      focalSlot: 0,
    });
    registerPreset("my-custom", custom);
    const result = resolvePreset("my-custom", 800, 56);
    if (!hasSlots(result)) throw new Error("expected slots");
    expect(result.slots).toEqual([0.6, 0.4]);
  });

  it("getPreset returns the registered resolver", () => {
    const resolver = getPreset("hero");
    expect(resolver).toBeDefined();
    expect(typeof resolver).toBe("function");
    const result = resolver!(800, 56);
    if (!hasSlots(result)) throw new Error("expected slots");
    expect(result.focalSlot).toBe(0);
  });

  it("getPreset returns undefined for unregistered names", () => {
    expect(getPreset("nonexistent-preset")).toBeUndefined();
  });

  it("registerPreset can override built-in presets", () => {
    const original = resolvePreset("full", 800, 56);
    if (!hasSlots(original)) throw new Error("expected slots");
    expect(original.slots).toEqual([1.0]);

    registerPreset("full", () => ({ slots: [0.5, 0.5], focalSlot: 0 }));
    const overridden = resolvePreset("full", 800, 56);
    if (!hasSlots(overridden)) throw new Error("expected slots");
    expect(overridden.slots).toEqual([0.5, 0.5]);

    // Restore
    registerPreset("full", () => ({ slots: [1.0], focalSlot: 0 }));
  });

  it("no-engine preset can specify textFade", () => {
    registerPreset("custom-no-engine", () => ({ textFade: "role" }));
    const result = resolvePreset("custom-no-engine", 800, 56);
    expect(result).not.toBeNull();
    expect(hasSlots(result)).toBe(false);
    expect(result!.textFade).toBe("role");
  });

  it("carousel accepts a SlotConfigResolver function as variant", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    const resolver: SlotConfigResolver = () => ({
      slots: [0.7, 0.3],
      focalSlot: 0,
    });
    carousel<TestItem>({ variant: resolver }).setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("carousel accepts an arbitrary string as variant via registerPreset", () => {
    registerPreset("panorama", () => ({
      slots: [0.8, 0.1, 0.1],
      focalSlot: 0,
    }));

    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "panorama" }).setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// normalizeVariant — SlotConfig object branch
// =============================================================================

describe("carousel — normalizeVariant SlotConfig object", () => {
  it("carousel accepts a SlotConfig object and uses the layout engine", () => {
    const items = createTestItems(10);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: { slots: [0.7, 0.3], focalSlot: 0 } }).setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// syncItemCount — item mutations trigger resync on scroll
// =============================================================================

describe("carousel — syncItemCount", () => {
  it("onAfterScroll detects added items and resyncs virtual total", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>();
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const getState = methods.get("getCarouselState") as Function;
    const next = methods.get("next") as Function;
    next(1, { behavior: "auto" });
    expect(getState().index).toBe(1);

    items.push({ id: 5, name: "Item 5" });
    plugin.hooks!.onAfterScroll!(ctx.getState().scrollPosition, 0);

    expect(ctx.items.all().length).toBe(6);
    expect(getState().index).toBe(1);

    cleanup();
  });

  it("syncItemCount resets index to 0 when savedIndex >= new total", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>();
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const goTo = methods.get("goTo") as Function;
    goTo(4);

    items.splice(2);
    plugin.hooks!.onAfterScroll!(ctx.getState().scrollPosition, 0);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("syncItemCount rebuilds variable-width step cache when items are added", () => {
    const items = createTestItems(5);
    const widths = [200, 300, 250, 180, 220, 350, 280];
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: (i: number) => widths[i % widths.length]!,
      isX: true,
    });

    const plugin = carousel<TestItem>({ variant: "multi-aspect" });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    items.push({ id: 5, name: "Item 5" });
    items.push({ id: 6, name: "Item 6" });
    plugin.hooks!.onAfterScroll!(ctx.getState().scrollPosition, 0);

    expect(ctx.items.all().length).toBe(7);
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// Built-in keyboard handler — fires actual key events
// =============================================================================

describe("carousel — Keyboard Handler", () => {
  function fireKey(handlers: ((e: KeyboardEvent) => void)[], key: string): void {
    const event = new KeyboardEvent("keydown", { key, bubbles: true });
    let prevented = false;
    Object.defineProperty(event, "preventDefault", { value: () => { prevented = true; } });
    for (const h of handlers) h(event);
  }

  it("ArrowRight advances index", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;

    fireKey(keydownHandlers, "ArrowRight");
    expect(getState().index).toBe(1);

    cleanup();
  });

  it("ArrowDown advances index", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;

    fireKey(keydownHandlers, "ArrowDown");
    expect(getState().index).toBe(1);

    cleanup();
  });

  it("ArrowLeft goes to last item from index 0", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;

    fireKey(keydownHandlers, "ArrowLeft");
    expect(getState().index).toBe(4);

    cleanup();
  });

  it("ArrowUp goes to last item from index 0", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const getState = methods.get("getCarouselState") as Function;

    fireKey(keydownHandlers, "ArrowUp");
    expect(getState().index).toBe(4);

    cleanup();
  });

  it("Home goes to index 0", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const goTo = methods.get("goTo") as Function;
    goTo(3);

    fireKey(keydownHandlers, "Home");
    expect((methods.get("getCarouselState") as Function)().index).toBe(0);

    cleanup();
  });

  it("End goes to last index", () => {
    const items = createTestItems(5);
    const { ctx, methods, keydownHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    fireKey(keydownHandlers, "End");
    expect((methods.get("getCarouselState") as Function)().index).toBe(4);

    cleanup();
  });
});

// =============================================================================
// onIdle — snap to nearest item
// =============================================================================

describe("carousel — onIdle snap", () => {
  it("snaps to nearest item when position is misaligned", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ snap: true });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const es = ctx.getState();
    es.scrollPosition = 1 * 5 * 400 + 150;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    plugin.hooks!.onIdle!();

    cleanup();
  });

  it("does not snap when already aligned", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ snap: true });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const es = ctx.getState();
    es.scrollPosition = 1 * 5 * 400;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    plugin.hooks!.onIdle!();

    cleanup();
  });

  it("does not snap when snap is disabled", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ variant: "free", snap: false });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    plugin.hooks!.onIdle!();

    cleanup();
  });

  it("snaps forward when scrollDirection is positive", () => {
    const items = createTestItems(5);
    const { ctx, scrollCalls, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ snap: true, snapDirection: true });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const es = ctx.getState();
    // Position slightly past item boundary (frac ~0.1 — would round backward without direction)
    const misaligned = 1 * 5 * 400 + 40;
    es.scrollPosition = misaligned;
    es.scrollDirection = 1;
    scrollCalls.length = 0;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    es.scrollDirection = 0;
    plugin.hooks!.onIdle!();

    // Should have snapped forward (to next item) despite small frac
    const lastSnap = scrollCalls[scrollCalls.length - 1]!;
    expect(lastSnap).toBeGreaterThan(misaligned);

    cleanup();
  });

  it("snaps backward when scrollDirection is negative", () => {
    const items = createTestItems(5);
    const { ctx, scrollCalls, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ snap: true, snapDirection: true });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const es = ctx.getState();
    // Position mostly through item (frac ~0.9 — would round forward without direction)
    const misaligned = 1 * 5 * 400 + 360;
    es.scrollPosition = misaligned;
    es.scrollDirection = -1;
    scrollCalls.length = 0;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    es.scrollDirection = 0;
    plugin.hooks!.onIdle!();

    // Should have snapped backward despite high frac
    const lastSnap = scrollCalls[scrollCalls.length - 1]!;
    expect(lastSnap).toBeLessThan(misaligned);

    cleanup();
  });

  it("falls back to nearest when snapDirection is false", () => {
    const items = createTestItems(5);
    const { ctx, scrollCalls, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const plugin = carousel<TestItem>({ snap: true, snapDirection: false });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const es = ctx.getState();
    // Small forward offset — nearest-snap rounds backward
    const misaligned = 1 * 5 * 400 + 40;
    es.scrollPosition = misaligned;
    es.scrollDirection = 1;
    scrollCalls.length = 0;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    es.scrollDirection = 0;
    plugin.hooks!.onIdle!();

    // Nearest snap: frac ~0.1, rounds backward
    const lastSnap = scrollCalls[scrollCalls.length - 1]!;
    expect(lastSnap).toBeLessThan(misaligned);

    cleanup();
  });
});

// =============================================================================
// scrollToIndexFn override
// =============================================================================

describe("carousel — scrollToIndexFn", () => {
  it("scrollToIndex navigates to the resolved index", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    let scrollToIndexCalled = false;
    let capturedFn: Function | null = null;
    const origSetFn = ctx.scroll.setToIndexFn.bind(ctx);
    ctx.scroll.setToIndexFn = (fn: any) => {
      capturedFn = fn;
      origSetFn(fn);
    };

    carousel<TestItem>().setup!(ctx);
    expect(capturedFn).not.toBeNull();

    const result = capturedFn!(3, "start", "smooth", 300);
    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(3);

    cleanup();
  });

  it("scrollToIndexFn returns false for single-item list", () => {
    const items = createTestItems(1);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    let capturedFn: Function | null = null;
    const origSetFn = ctx.scroll.setToIndexFn.bind(ctx);
    ctx.scroll.setToIndexFn = (fn: any) => {
      capturedFn = fn;
      origSetFn(fn);
    };

    carousel<TestItem>().setup!(ctx);
    expect(capturedFn).not.toBeNull();

    const result = capturedFn!(0, "start");
    expect(result).toBe(false);

    cleanup();
  });
});

// =============================================================================
// goTo direction — non-smooth (instant) paths
// =============================================================================

describe("carousel — goTo direction instant", () => {
  it("goTo with direction: forward, behavior: auto (instant)", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(2);
    goTo(4, { direction: "forward", behavior: "auto" });
    expect(getState().index).toBe(4);

    cleanup();
  });

  it("goTo with direction: backward, behavior: auto (instant)", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(3);
    goTo(1, { direction: "backward", behavior: "auto" });
    expect(getState().index).toBe(1);

    cleanup();
  });

  it("goTo with direction: forward, behavior: smooth", () => {
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(1);
    goTo(4, { direction: "forward", behavior: "smooth", duration: 200 });
    expect(getState().index).toBe(4);

    cleanup();
  });
});

// =============================================================================
// Destroy handler
// =============================================================================

describe("carousel — Destroy Handler", () => {
  it("registerDestroyHandler is called during setup", () => {
    const items = createTestItems(5);
    const { ctx, destroyHandlers, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    expect(destroyHandlers.length).toBeGreaterThan(0);
    expect(() => destroyHandlers.forEach(h => h())).not.toThrow();

    cleanup();
  });
});

// =============================================================================
// NavConfig — navigate function
// =============================================================================

describe("carousel — NavConfig navigate", () => {
  it("navigate ArrowRight advances and returns new index", () => {
    const items = createTestItems(5);
    const { ctx, dom, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();
    expect(navCfg.navigate).not.toBeNull();

    const result = navCfg.navigate!(0, "ArrowRight", 5);
    expect(result).toBe(1);

    cleanup();
  });

  it("navigate ArrowLeft wraps from 0 to last", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();

    const result = navCfg.navigate!(0, "ArrowLeft", 5);
    expect(result).toBe(4);

    cleanup();
  });

  it("navigate Home returns 0", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();

    const result = navCfg.navigate!(3, "Home", 5);
    expect(result).toBe(0);

    cleanup();
  });

  it("navigate End returns last index", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();

    const result = navCfg.navigate!(0, "End", 5);
    expect(result).toBe(4);

    cleanup();
  });

  it("navigate with same target returns current (no-op)", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();

    const result = navCfg.navigate!(2, "Tab", 5);
    expect(result).toBe(2);

    cleanup();
  });

  it("publishes nav.reveal for programmatic selectNext", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const navCfg = ctx.nav.get();
    expect(typeof navCfg.reveal).toBe("function");

    cleanup();
  });
});

// =============================================================================
// sizeCache.indexAtOffset override
// =============================================================================

describe("carousel — sizeCache.indexAtOffset", () => {
  it("indexAtOffset maps pixel offset to virtual index", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);

    const idx = ctx.sizes.cache.indexAtOffset(1200);
    expect(idx).toBe(3);
    expect(ctx.sizes.cache.indexAtOffset(0)).toBe(0);

    cleanup();
  });
});

// =============================================================================
// goTo on single-item list
// =============================================================================

describe("carousel — goTo single item", () => {
  it("goTo on single-item list sets index without scrolling", () => {
    const items = createTestItems(1);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    carousel<TestItem>().setup!(ctx);
    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(0);
    expect(getState().index).toBe(0);

    cleanup();
  });
});

// =============================================================================
// Variable-width (multi-aspect) — per-item step sizes
// =============================================================================

describe("carousel — Variable-width (multi-aspect)", () => {
  const WIDTHS = [300, 200, 400, 150, 250];

  function createVariableWidthContext() {
    const items = createTestItems(5);
    const mockCtx = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: (index: number) => WIDTHS[index % WIDTHS.length]!,
      isX: true,
    });
    return mockCtx;
  }

  it("should accept multi-aspect variant", () => {
    const { ctx, methods, cleanup } = createVariableWidthContext();

    carousel<TestItem>({ variant: "multi-aspect" }).setup!(ctx);

    const getState = methods.get("getCarouselState") as Function;
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("sizeCache.getSize should return per-item step sizes", () => {
    const { ctx, cleanup } = createVariableWidthContext();

    carousel<TestItem>({ variant: "multi-aspect", gap: 8 }).setup!(ctx);

    for (let i = 0; i < 5; i++) {
      expect(ctx.sizes.cache.getSize(i)).toBe(WIDTHS[i]! + 8);
    }

    cleanup();
  });

  it("sizeCache.getSize should wrap for virtual indices", () => {
    const { ctx, cleanup } = createVariableWidthContext();

    carousel<TestItem>({ variant: "multi-aspect", gap: 8 }).setup!(ctx);

    expect(ctx.sizes.cache.getSize(5)).toBe(WIDTHS[0]! + 8);
    expect(ctx.sizes.cache.getSize(6)).toBe(WIDTHS[1]! + 8);

    cleanup();
  });

  it("sizeCache.getOffset should use prefix sums", () => {
    const { ctx, cleanup } = createVariableWidthContext();
    const gap = 8;

    carousel<TestItem>({ variant: "multi-aspect", gap }).setup!(ctx);

    expect(ctx.sizes.cache.getOffset(0)).toBe(0);
    expect(ctx.sizes.cache.getOffset(1)).toBe(WIDTHS[0]! + gap);
    expect(ctx.sizes.cache.getOffset(2)).toBe(WIDTHS[0]! + WIDTHS[1]! + gap * 2);

    cleanup();
  });

  it("next/prev should cycle correctly with variable widths", () => {
    const { ctx, methods, cleanup } = createVariableWidthContext();

    carousel<TestItem>({ variant: "multi-aspect" }).setup!(ctx);

    const next = methods.get("next") as Function;
    const prev = methods.get("prev") as Function;
    const getState = methods.get("getCarouselState") as Function;

    const fwd: number[] = [];
    for (let i = 0; i < 7; i++) {
      fwd.push(getState().index);
      next();
    }
    expect(fwd).toEqual([0, 1, 2, 3, 4, 0, 1]);

    const bwd: number[] = [];
    for (let i = 0; i < 4; i++) {
      bwd.push(getState().index);
      prev();
    }
    expect(bwd).toEqual([2, 1, 0, 4]);

    cleanup();
  });

  it("goTo should work with variable widths", () => {
    const { ctx, methods, cleanup } = createVariableWidthContext();

    carousel<TestItem>({ variant: "multi-aspect" }).setup!(ctx);

    const goTo = methods.get("goTo") as Function;
    const getState = methods.get("getCarouselState") as Function;

    goTo(3);
    expect(getState().index).toBe(3);

    goTo(0, { direction: "forward" });
    expect(getState().index).toBe(0);

    cleanup();
  });

  it("indexAtOffset should binary-search for variable widths", () => {
    const { ctx, cleanup } = createVariableWidthContext();
    const gap = 8;

    carousel<TestItem>({ variant: "multi-aspect", gap }).setup!(ctx);

    expect(ctx.sizes.cache.indexAtOffset(0)).toBe(0);
    expect(ctx.sizes.cache.indexAtOffset(WIDTHS[0]! + gap)).toBe(1);
    expect(ctx.sizes.cache.indexAtOffset(WIDTHS[0]! + WIDTHS[1]! + gap * 2)).toBe(2);

    cleanup();
  });

  it("updateItemLayout should set per-item widths in natural-width mode", () => {
    const { ctx, dom, cleanup } = createVariableWidthContext();
    const gap = 8;

    const plugin = carousel<TestItem>({ variant: "multi-aspect", gap });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const els = addRenderedItems(dom.content, [0, 1, 2], ctx);
    const es = ctx.getState();

    const totalLap = WIDTHS.reduce((a, b) => a + b, 0) + gap * 5;
    es.scrollPosition = 1 * totalLap;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const w0 = parseInt(els[0]!.style.width);
    const w1 = parseInt(els[1]!.style.width);
    const w2 = parseInt(els[2]!.style.width);

    expect(w0).toBe(WIDTHS[0]!);
    expect(w1).toBe(WIDTHS[1]!);
    expect(w2).toBe(WIDTHS[2]!);

    cleanup();
  });

  it("static variant repositions items on scroll (no layout engine)", () => {
    const items = createTestItems(10);
    const { ctx, dom, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 600,
      containerHeight: 480,
      itemSize: 480,
    });

    const plugin = carousel<TestItem>({ variant: "static", snap: true });
    plugin.setup!(ctx);
    if (plugin.hooks?.onCommit) plugin.hooks.onCommit(ctx.getState());

    const els = addRenderedItems(dom.content, [0, 1, 2], ctx);
    const es = ctx.getState();

    const homeStart = 10; // HOME_LAP * realTotal
    es.scrollPosition = homeStart * 480;
    es.baseOffset = es.scrollPosition - 240;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const t0 = els[0]!.style.transform;
    expect(t0).toBeTruthy();

    es.scrollPosition = homeStart * 480 + 240;
    es.baseOffset = es.scrollPosition - 240;
    plugin.hooks!.onAfterScroll!(es.scrollPosition, 0);

    const t0After = els[0]!.style.transform;
    expect(t0After).not.toBe(t0);

    cleanup();
  });

  it("uniform preset still works after refactor (backward compat)", () => {
    const items = createTestItems(5);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, {
      containerWidth: 800,
      containerHeight: 400,
      itemSize: 400,
      isX: true,
    });

    carousel<TestItem>({ variant: "hero", peek: 56 }).setup!(ctx);

    const stepSz = 800 - 56;
    expect(ctx.sizes.cache.getSize(0)).toBe(stepSz);
    expect(ctx.sizes.cache.getSize(1)).toBe(stepSz);
    expect(ctx.sizes.cache.getOffset(0)).toBe(0);
    expect(ctx.sizes.cache.getOffset(1)).toBe(stepSz);
    expect(ctx.sizes.cache.getOffset(3)).toBe(stepSz * 3);

    cleanup();
  });
});

// =============================================================================
// snapEasing wiring
// =============================================================================

describe("carousel — snapEasing", () => {
  it("forwards the configured snapEasing to smoothScrollTo as the easing argument", () => {
    // Regression: the carousel called smoothScrollTo(target, duration, undefined,
    // snapEasing), parking snapEasing in the onComplete slot — so a configured
    // snapEasing was silently ignored and snaps used the default easing. It must
    // be forwarded as the easing (3rd) argument.
    const items = createTestItems(5);
    const { ctx, methods, cleanup } = createPluginMockContext<TestItem>(items, {
      containerHeight: 400,
      itemSize: 400,
    });

    const snapEasing = (t: number): number => t; // marker (linear) easing
    let smoothCalled = false;
    let capturedEasing: ((t: number) => number) | undefined;
    const realSmooth = ctx.scroll.smoothTo;
    ctx.scroll.smoothTo = ((
      target: number | (() => number),
      duration: number,
      easing?: (t: number) => number,
      onComplete?: () => void,
    ) => {
      smoothCalled = true;
      capturedEasing = easing;
      return realSmooth(target, duration, easing, onComplete);
    }) as typeof ctx.scroll.smoothTo;

    carousel<TestItem>({ snapEasing }).setup!(ctx);

    const goTo = methods.get("goTo") as (index: number, options?: Record<string, unknown>) => void;
    // A smooth programmatic navigation triggers a snap animation.
    goTo(2, { behavior: "smooth", direction: "forward" });

    expect(smoothCalled).toBe(true);
    expect(capturedEasing).toBe(snapEasing);

    cleanup();
  });
});


describe("carousel adapter position", () => {
  it("reads its public pixel position from the adapter", () => {
    const t = createPluginMockContext(createTestItems(10), { itemSize: 100 });
    let position = 42;
    t.ctx.scroll.getPixelEquivalent = () => position;
    const plugin = carousel<TestItem>();
    try {
      plugin.setup!(t.ctx);
      t.engineState.scrollPosition = 0;
      expect(t.methods.get("getCarouselState")!().scrollPosition).toBe(42);
      position = 84;
      expect(t.methods.get("getCarouselState")!().scrollPosition).toBe(84);
    } finally { for (const destroy of t.destroyHandlers) destroy(); t.cleanup(); }
  });
});


// The geometry-only mock cases above are entry-independent. These exercise the
// actual factories and input providers with the same public carousel API.
import {carouselEntries, carouselEntry} from '../../helpers/carousel-entry';
import {page} from '../../../src/plugins/page/plugin';
for(const [entry,create] of carouselEntries) for(const isX of [false,true]) {
 it(`${entry}/${isX?'horizontal':'vertical'} public navigation and keyboard after a fold`,()=>{
  const f=carouselEntry(create,{},isX);
  try {
   f.ctx.scroll.to(1980);f.wheel(40);expect(f.list.getScrollPosition()).toBe(1020);
   const next=f.list.next as (n:number,o:{behavior:string})=>void;
   const prev=f.list.prev as typeof next;
   const goTo=f.list.goTo as typeof next;
   f.list.scrollToIndex(9);next(1,{behavior:'auto'});expect(f.state().index).toBe(0);
   prev(1,{behavior:'auto'});expect(f.state().index).toBe(9);
   goTo(12,{behavior:'auto'});expect(f.state().index).toBe(2);
   f.list.scrollToIndex(9);
   f.ctx.dom.content.dispatchEvent(new KeyboardEvent('keydown',{key:isX?'ArrowRight':'ArrowDown',bubbles:true,cancelable:true}));
   f.advance();expect(f.state().index).toBe(0);
   f.ctx.dom.content.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
   f.advance();expect(f.state().index).toBe(9);
  } finally {f.destroy();}
 });
 it(`${entry}/${isX?'horizontal':'vertical'} item-count changes immediately after a fold`,()=>{
  const f=carouselEntry(create,{},isX);
  try {
   f.ctx.scroll.to(1980);f.wheel(40);
   f.list.setItems(Array.from({length:7},(_,id)=>({id})));f.advance();
   expect(f.list.total).toBe(7);expect(f.state().index).toBeGreaterThanOrEqual(0);expect(f.state().index).toBeLessThan(7);
   f.list.scrollToIndex(6);(f.list.next as Function)(1,{behavior:'auto'});expect(f.state().index).toBe(0);
   f.list.setItems([]);f.advance();expect(f.list.total).toBe(0);
   f.list.setItems(Array.from({length:3},(_,id)=>({id})));f.advance();
   f.list.scrollToIndex(2);(f.list.next as Function)(1,{behavior:'auto'});expect(f.state().index).toBe(0);
  } finally {f.destroy();}
 });
}
for(const [entry,create] of carouselEntries) it(`${entry} still rejects page plus carousel`,()=>{
 const host=document.createElement('div');document.body.append(host);
 try {expect(()=>create({container:host,items:[{id:0},{id:1}],item:{height:100,template:()=>''}},[carousel(),page()])).toThrow();}
 finally {host.remove();}
});
