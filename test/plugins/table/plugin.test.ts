/**
 * vlist — Table Plugin Tests
 * Tests for table() plugin: initialization, configuration, render pipeline,
 * resize handlers, public methods, and event emission.
 *
 * Uses createPluginMockContext to verify the plugin wires correctly without
 * needing a full materialized vlist instance.
 */

import { registerDOM, unregisterDOM } from "../../helpers/dom";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { createVList } from "../../../src/core/create";
import { table, type TableMethods } from "../../../src/plugins/table/plugin";
import { columnPin, type ColumnPinMethods } from "../../../src/plugins/table/pin";
import { selection, type SelectionMethods } from "../../../src/plugins/selection/plugin";
import { autosize } from "../../../src/plugins/autosize/plugin";
import type { VList } from "../../../src/core/types";
import type { VListItem } from "../../../src/types";
import type { TableColumn, ColumnResizeEvent, ColumnPinEvent } from "../../../src/plugins/table/types";
import { createPluginMockContext } from "../../helpers/plugin-context";
import type { PluginTestContext } from "../../helpers/plugin-context";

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
  email: string;
  role: string;
}

const testColumns: TableColumn<TestItem>[] = [
  { key: "name", label: "Name", width: 200 },
  { key: "email", label: "Email", width: 300 },
  { key: "role", label: "Role", width: 100 },
];

function createTestItems(count: number): TestItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    name: `User ${i}`,
    email: `user${i}@test.com`,
    role: i % 2 === 0 ? "admin" : "user",
  }));
}

interface TableTestContext {
  ctx: PluginTestContext<TestItem>["ctx"];
  engineState: PluginTestContext<TestItem>["engineState"];
  dom: PluginTestContext<TestItem>["dom"];
  methods: PluginTestContext<TestItem>["methods"];
  destroyHandlers: PluginTestContext<TestItem>["destroyHandlers"];
  clickHandlers: PluginTestContext<TestItem>["clickHandlers"];
  keydownHandlers: PluginTestContext<TestItem>["keydownHandlers"];
  items: PluginTestContext<TestItem>["items"];
  scrollCalls: PluginTestContext<TestItem>["scrollCalls"];
  readonly renderFnReplaced: boolean;
  cleanup: PluginTestContext<TestItem>["cleanup"];
  emitted: Array<{ event: string; payload: any }>;
}

function createTableMockContext(overrides?: {
  itemCount?: number;
  scrollTop?: number;
  containerSize?: number;
  containerWidth?: number;
}): TableTestContext {
  const itemCount = overrides?.itemCount ?? 100;
  const items = createTestItems(itemCount);

  const result = createPluginMockContext<TestItem>(items, {
    itemSize: 40,
    containerHeight: overrides?.containerSize ?? 600,
    containerWidth: overrides?.containerWidth ?? 800,
  });

  // Override engineState scroll position if requested
  if (overrides?.scrollTop !== undefined) {
    result.engineState.scrollPosition = overrides.scrollTop;
  }

  // Inject a tracking emitter BEFORE plugin.setup!() so plugin captures it
  const emitted: Array<{ event: string; payload: any }> = [];
  const trackingEmitter = {
    on: () => () => {},
    off: () => {},
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
    },
    clear: () => {},
  };
  (result.ctx as any).emitter = trackingEmitter;

  return {
    ctx: result.ctx,
    engineState: result.engineState,
    dom: result.dom,
    methods: result.methods,
    destroyHandlers: result.destroyHandlers,
    clickHandlers: result.clickHandlers,
    keydownHandlers: result.keydownHandlers,
    items: result.items,
    scrollCalls: result.scrollCalls,
    get renderFnReplaced() { return result.renderFnReplaced; },
    cleanup: result.cleanup,
    emitted,
  };
}

// =============================================================================
// table — Factory Tests
// =============================================================================

describe("table - Factory", () => {
  it("should create a plugin with name and priority", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
    });

    expect(plugin.name).toBe("table");
    expect(plugin.priority).toBe(10);
  });

  it("should declare conflicts with grid, masonry and autosize", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
    });

    expect(plugin.conflicts).toContain("grid");
    expect(plugin.conflicts).toContain("masonry");
    expect(plugin.conflicts).toContain("autosize");
  });

  it("should throw if columns is empty", () => {
    expect(() => {
      table({ columns: [], rowHeight: 40 });
    }).toThrow("columns must be a non-empty array");
  });

  it("should throw if both rowHeight and estimatedRowHeight are missing", () => {
    expect(() => {
      table({ columns: testColumns } as any);
    }).toThrow("either rowHeight or estimatedRowHeight is required");
  });

  it("should accept valid configuration", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
      headerHeight: 44,
      resizable: true,
      columnBorders: true,
      rowBorders: false,
    });

    expect(plugin.name).toBe("table");
  });
});

// =============================================================================
// table + autosize
// =============================================================================

describe("table — conflicts with autosize", () => {
  it("throws at creation in either plugin order", () => {
    // autosize (priority 5) installs a measuring size function, then table
    // (priority 10) replaces it with the fixed row height. The cells are
    // position:absolute, so that measurement is 0 and the rows never grow.
    // The name set is complete before conflicts are checked, so the message
    // does not depend on which plugin the caller wrote first.
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(container, "clientWidth", { value: 600, configurable: true });
    document.body.appendChild(container);
    const items: TestItem[] = [
      { id: 1, name: "Ada", email: "ada@example.com", role: "admin" },
      { id: 2, name: "Bea", email: "bea@example.com", role: "editor" },
    ];
    const config = {
      container,
      items,
      item: {
        estimatedHeight: 40,
        template: (row: TestItem) => row.name,
      },
    };
    const tablePlugin = () => table<TestItem>({ columns: testColumns, rowHeight: 40 });
    const orders = [
      [tablePlugin(), autosize<TestItem>()],
      [autosize<TestItem>(), tablePlugin()],
    ];
    // Record both orders before asserting, so a missing declaration shows
    // each one building a list rather than stopping at the first.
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
        '[vlist] Plugin "table" conflicts with "autosize"',
        '[vlist] Plugin "table" conflicts with "autosize"',
      ]);
      expect(container.children.length).toBe(0);
    } finally {
      container.remove();
    }
  });
});

// =============================================================================
// table — Setup
// =============================================================================

describe("table - Setup", () => {
  it("should add table CSS class to root", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.classList.contains("vlist--table")).toBe(true);
    cleanup();
  });

  it("should set role=grid on root", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.getAttribute("role")).toBe("grid");
    cleanup();
  });

  it("should set role=rowgroup on content", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.content.getAttribute("role")).toBe("rowgroup");
    cleanup();
  });

  it("should set aria-colcount on root", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.getAttribute("aria-colcount")).toBe("3");
    cleanup();
  });

  it("should throw if horizontal is true", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, { isX: true });

    expect(() => plugin.validateConfig!(ctx.config)).toThrow("cannot be used with horizontal orientation");
    cleanup();
  });

  it("should throw if reverse is true", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const items = createTestItems(10);
    const { ctx, cleanup } = createPluginMockContext<TestItem>(items, { reverse: true });

    expect(() => plugin.validateConfig!(ctx.config)).toThrow("cannot be used with reverse mode");
    cleanup();
  });

  it("should create a table header element in the root", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const header = dom.root.querySelector(".vlist-table-header");
    expect(header).not.toBeNull();
    cleanup();
  });

  it("should create header cells for each column", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const cells = dom.root.querySelectorAll(".vlist-table-header-cell");
    expect(cells.length).toBe(3);
    cleanup();
  });

  it("should set header height CSS variable on root", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
      headerHeight: 44,
    });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.style.getPropertyValue("--vlist-table-header-height")).toBe("44px");
    cleanup();
  });

  it("should default header height to rowHeight when fixed", () => {
    const plugin = table({ columns: testColumns, rowHeight: 36 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.style.getPropertyValue("--vlist-table-header-height")).toBe("36px");
    cleanup();
  });

  it("should set content min-width to total column width", () => {
    // fillWidth: false opts out of the default "spacer" fill so the content
    // width is exactly the sum of the columns.
    const plugin = table({ columns: testColumns, rowHeight: 40, fillWidth: false });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    // 200 + 300 + 100 = 600
    expect(dom.content.style.minWidth).toBe("600px");
    cleanup();
  });

  it("defaults fillWidth to 'spacer' (fills the container width)", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    // Columns sum to 600 but the container is wider — the default spacer fill
    // extends the content to the full container width.
    expect(dom.content.style.minWidth).toBe("800px");
    cleanup();
  });

  it("should replace render function via setRenderFn", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const mockCtx = createTableMockContext();

    plugin.setup!(mockCtx.ctx);

    expect(mockCtx.renderFnReplaced).toBe(true);
    mockCtx.cleanup();
  });

  it("should register a destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, destroyHandlers, cleanup } = createTableMockContext();

    const beforeCount = destroyHandlers.length;
    plugin.setup!(ctx);

    expect(destroyHandlers.length).toBe(beforeCount + 1);
    cleanup();
  });
});

// =============================================================================
// table — Render Functions (CRITICAL)
// =============================================================================

describe("table - Render Functions", () => {
  it("should replace render functions via setRenderFn", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const mockCtx = createTableMockContext();

    plugin.setup!(mockCtx.ctx);

    expect(mockCtx.renderFnReplaced).toBe(true);
    mockCtx.cleanup();
  });

  it("should not render if destroyed", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    engineState.destroyed = true;

    // Should not throw
    ctx.render.ifNeeded();
    ctx.render.force();
    cleanup();
  });

  it("re-commits row transforms when baseOffset moves with an unchanged range (issue 025)", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ itemCount: 1000, scrollTop: 4000 });
    plugin.setup!(ctx);

    engineState.baseOffset = 4000;
    ctx.render.force();
    const row = dom.content.querySelector("[data-index='100']") as HTMLElement;
    const before = row.style.transform;

    // Sub-row step: identical rendered range, baseOffset moved by 12 px.
    engineState.scrollPosition = 3988;
    engineState.baseOffset = 3988;
    ctx.render.ifNeeded();
    expect(row.style.transform).not.toBe(before);
    expect(row.style.transform).toContain("12px");
    cleanup();
  });

  it("should render rows on first renderIfNeeded call", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // With container 200px and row height 40px, should see ~5 visible rows + overscan
    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBeGreaterThan(0);
    cleanup();
  });

  it("should skip render when scroll position and container size unchanged", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);

    // First render
    ctx.render.ifNeeded();
    const rowCount1 = dom.content.querySelectorAll(".vlist-table-row").length;

    // Second render with same state — should be a no-op (early exit)
    ctx.render.ifNeeded();
    const rowCount2 = dom.content.querySelectorAll(".vlist-table-row").length;

    expect(rowCount2).toBe(rowCount1);
    cleanup();
  });

  it("should re-render when scroll position changes", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({
      containerSize: 200,
      scrollTop: 0,
    });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const firstRowBefore = dom.content.querySelector(".vlist-table-row[data-index='0']");
    expect(firstRowBefore).not.toBeNull();

    // Scroll down
    engineState.scrollPosition = 800; // 800 / 40 = row 20
    ctx.render.ifNeeded();

    // Rows around index 20 should exist
    const row20 = dom.content.querySelector(".vlist-table-row[data-index='20']");
    expect(row20).not.toBeNull();
    cleanup();
  });

  it("should force render even when position unchanged", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // Force render should work even though nothing changed
    ctx.render.force();

    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBeGreaterThan(0);
    cleanup();
  });

  it("should handle zero total items gracefully", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ itemCount: 0 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBe(0);
    cleanup();
  });

  it("should handle zero container height gracefully", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext({ containerSize: 0 });
    engineState.containerSize = 0;

    plugin.setup!(ctx);

    // Should not throw — graceful handling is the requirement
    ctx.render.ifNeeded();

    cleanup();
  });
});

// =============================================================================
// table — Engine State Updates
// =============================================================================

describe("table - Engine State", () => {
  it("should update engineState.prevRangeStart/End on render", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);

    expect(engineState.prevRangeStart).toBe(0);
    expect(engineState.prevRangeEnd).toBe(-1);

    ctx.render.ifNeeded();

    expect(engineState.prevRangeStart).toBeGreaterThanOrEqual(0);
    expect(engineState.prevRangeEnd).toBeGreaterThanOrEqual(0);
    cleanup();
  });

  it("should track scrollPosition in engineState", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext({
      containerSize: 200,
      scrollTop: 160,
    });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // engineState.scrollPosition was set to 160 before render
    expect(engineState.scrollPosition).toBe(160);
    cleanup();
  });

  it("should update renderRange with overscan", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext({
      containerSize: 200,
      scrollTop: 200,
    });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // Render range should extend by overscan beyond visible range
    // visStart at scroll=200, rowHeight=40 → index 5
    // visEnd at scroll=200+200=400, rowHeight=40 → index 9 (approx)
    // renderStart = max(0, 5 - 2) = 3; renderEnd = min(99, 9 + 2) = 11
    expect(engineState.prevRangeStart).toBeLessThan(5);
    expect(engineState.prevRangeEnd).toBeGreaterThan(9);
    cleanup();
  });
});

// =============================================================================
// table — Event Emission
// =============================================================================

describe("table - Events", () => {
  it("should emit column:resize when resizeColumn is called", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    const resizeColumn = tableCtx.methods.get("resizeColumn") as (k: string | number, w: number) => void;
    resizeColumn("name", 250);

    const resizeEvents = tableCtx.emitted.filter(e => e.event === "column:resize");
    expect(resizeEvents.length).toBe(1);
    expect(resizeEvents[0]!.payload.key).toBe("name");
    expect(resizeEvents[0]!.payload.width).toBe(250);
    tableCtx.cleanup();
  });

  it("should emit column:sort when sortable header cell is clicked", () => {
    const sortableColumns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200, sortable: true },
    ];
    const plugin = table({ columns: sortableColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    const headerCells = tableCtx.dom.root.querySelectorAll(".vlist-table-header-cell");
    const nameHeader = headerCells[0] as HTMLElement;
    const clickEvt = new MouseEvent("click", { bubbles: true });
    nameHeader.dispatchEvent(clickEvt);

    const sortEvents = tableCtx.emitted.filter(e => e.event === "column:sort");
    expect(sortEvents.length).toBe(1);
    expect(sortEvents[0]!.payload.key).toBe("name");
    tableCtx.cleanup();
  });
});

// =============================================================================
// table — Public Methods
// =============================================================================

describe("table - Public Methods", () => {
  it("should expose updateColumns method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("updateColumns")).toBe(true);
    cleanup();
  });

  it("should expose resizeColumn method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("resizeColumn")).toBe(true);
    cleanup();
  });

  it("should expose getColumnWidths method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("getColumnWidths")).toBe(true);
    cleanup();
  });

  it("should expose setSort method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("setSort")).toBe(true);
    cleanup();
  });

  it("should expose getSort method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("getSort")).toBe(true);
    cleanup();
  });

  it("should expose _getTableLayout internal method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(methods.has("_getTableLayout")).toBe(true);
    const getLayout = methods.get("_getTableLayout") as Function;
    const layout = getLayout();
    expect(layout).toBeDefined();
    expect(layout.columns.length).toBe(3);
    cleanup();
  });

  it("getColumnWidths should return current widths keyed by column key", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const getColumnWidths = methods.get("getColumnWidths") as () => Record<string, number>;
    const widths = getColumnWidths();

    expect(widths.name).toBe(200);
    expect(widths.email).toBe(300);
    expect(widths.role).toBe(100);
    cleanup();
  });

  it("setSort should update sort state", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const setSort = methods.get("setSort") as (key: string | null, dir?: "asc" | "desc") => void;
    const getSort = methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };

    setSort("name", "desc");
    const sort = getSort();
    expect(sort.key).toBe("name");
    expect(sort.direction).toBe("desc");
    cleanup();
  });

  it("setSort with null should clear sort", () => {
    const plugin = table<TestItem>({
      columns: testColumns,
      rowHeight: 40,
      sort: { key: "name", direction: "asc" },
    });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const setSort = methods.get("setSort") as (key: string | null, dir?: "asc" | "desc") => void;
    const getSort = methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };

    setSort(null);
    const sort = getSort();
    expect(sort.key).toBeNull();
    cleanup();
  });

  it("resizeColumn by key should emit column:resize", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    const resizeColumn = tableCtx.methods.get("resizeColumn") as (keyOrIndex: string | number, width: number) => void;
    resizeColumn("name", 250);

    const resizeEvents = tableCtx.emitted.filter(e => e.event === "column:resize");
    expect(resizeEvents.length).toBe(1);
    expect(resizeEvents[0]!.payload.key).toBe("name");
    expect(resizeEvents[0]!.payload.width).toBe(250);
    expect(resizeEvents[0]!.payload.previousWidth).toBe(200);
    tableCtx.cleanup();
  });

  it("resizeColumn by index should emit column:resize", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    const resizeColumn = tableCtx.methods.get("resizeColumn") as (keyOrIndex: string | number, width: number) => void;
    resizeColumn(1, 400);

    const resizeEvents = tableCtx.emitted.filter(e => e.event === "column:resize");
    expect(resizeEvents.length).toBe(1);
    expect(resizeEvents[0]!.payload.key).toBe("email");
    expect(resizeEvents[0]!.payload.width).toBe(400);
    tableCtx.cleanup();
  });

  it("resizeColumn with invalid key should be a no-op", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    const resizeColumn = tableCtx.methods.get("resizeColumn") as (keyOrIndex: string | number, width: number) => void;
    resizeColumn("nonexistent", 250);

    const resizeEvents = tableCtx.emitted.filter(e => e.event === "column:resize");
    expect(resizeEvents.length).toBe(0);
    tableCtx.cleanup();
  });

  it("updateColumns should rebuild header and re-render", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40, fillWidth: false });
    const { ctx, methods, dom, engineState, cleanup } = createTableMockContext();
    engineState.containerSize = 600;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const updateColumns = methods.get("updateColumns") as (cols: TableColumn<TestItem>[]) => void;
    const newColumns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 150 },
      { key: "email", label: "Email", width: 350 },
    ];

    updateColumns(newColumns);

    // Header should have been rebuilt with 2 columns
    const headerCells = dom.root.querySelectorAll(".vlist-table-header-cell");
    expect(headerCells.length).toBe(2);

    // Content width should be updated
    expect(dom.content.style.minWidth).toBe("500px");

    cleanup();
  });
});

// =============================================================================
// table — Resize Handler (via plugin.hooks.onResize)
// =============================================================================

describe("table - Resize Handler", () => {
  it("should handle resize events without errors", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, engineState, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    // Update crossSize to simulate the resize context
    engineState.crossSize = 1000;

    // Should not throw
    plugin.hooks?.onResize?.(1000, 600);

    cleanup();
  });

  it("should re-resolve column widths on container resize", () => {
    const columns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200 },
      { key: "email", label: "Email" }, // flex column
    ];

    const plugin = table({ columns, rowHeight: 40 });
    const { ctx, methods, engineState, cleanup } = createTableMockContext({ containerWidth: 800 });

    plugin.setup!(ctx);

    const getLayout = methods.get("_getTableLayout") as () => any;
    const layout = getLayout();

    // Initial flex column width based on container 800 - 200 = 600
    const initialEmailWidth = layout.columns[1].width;
    expect(initialEmailWidth).toBe(600);

    // Resize container to 1000
    engineState.crossSize = 1000;
    plugin.hooks?.onResize?.(1000, 600);

    // Flex column should expand to fill: 1000 - 200 = 800
    const newEmailWidth = layout.columns[1].width;
    expect(newEmailWidth).toBe(800);

    cleanup();
  });

  it("should update content min-width after resize", () => {
    const columns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200 },
      { key: "email", label: "Email" }, // flex
    ];

    const plugin = table({ columns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    engineState.crossSize = 1200;
    plugin.hooks?.onResize?.(1200, 600);

    expect(dom.content.style.minWidth).toBe("1200px");
    cleanup();
  });
});

// =============================================================================
// table — Sort Configuration
// =============================================================================

describe("table - Sort", () => {
  it("should initialize with sort state from config", () => {
    const plugin = table<TestItem>({
      columns: [
        { key: "name", label: "Name", width: 200, sortable: true },
        { key: "email", label: "Email", width: 300, sortable: true },
      ],
      rowHeight: 40,
      sort: { key: "name", direction: "desc" },
    });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const getSort = methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };
    const sort = getSort();
    expect(sort.key).toBe("name");
    expect(sort.direction).toBe("desc");
    cleanup();
  });

  it("should default sort direction to asc", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const getSort = methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };
    const sort = getSort();
    expect(sort.key).toBeNull();
    expect(sort.direction).toBe("asc");
    cleanup();
  });
});

// =============================================================================
// table — Configuration Options
// =============================================================================

describe("table - Configuration", () => {
  it("should support function-based row height", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: (index: number) => (index % 2 === 0 ? 40 : 60),
    });
    const { ctx, dom, engineState, cleanup } = createTableMockContext();
    engineState.containerSize = 500;

    // Should not throw
    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBeGreaterThan(0);
    cleanup();
  });

  it("should use default header height of 40 for function-based rowHeight", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: (index: number) => 40 + index,
    });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.style.getPropertyValue("--vlist-table-header-height")).toBe("40px");
    cleanup();
  });

  it("should support explicit header height", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
      headerHeight: 56,
    });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.style.getPropertyValue("--vlist-table-header-height")).toBe("56px");
    cleanup();
  });

  it("should respect resizable: false on global config", () => {
    const columns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200 },
    ];

    const plugin = table({
      columns,
      rowHeight: 40,
      resizable: false,
    });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const getLayout = methods.get("_getTableLayout") as () => any;
    const layout = getLayout();
    expect(layout.columns[0].resizable).toBe(false);
    cleanup();
  });

  it("should respect per-column resizable override", () => {
    const columns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200, resizable: false },
      { key: "email", label: "Email", width: 300, resizable: true },
    ];

    const plugin = table({
      columns,
      rowHeight: 40,
      resizable: true,
    });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const getLayout = methods.get("_getTableLayout") as () => any;
    const layout = getLayout();
    expect(layout.columns[0].resizable).toBe(false);
    expect(layout.columns[1].resizable).toBe(true);
    cleanup();
  });
});

// =============================================================================
// table — Destroy
// =============================================================================

describe("table - Destroy", () => {
  it("should remove table CSS class on destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, destroyHandlers, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    expect(dom.root.classList.contains("vlist--table")).toBe(true);

    // Run destroy handlers
    for (const handler of destroyHandlers) {
      handler();
    }

    expect(dom.root.classList.contains("vlist--table")).toBe(false);
    cleanup();
  });

  it("should remove role from root and content on destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, destroyHandlers, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    expect(dom.root.getAttribute("role")).toBe("grid");
    expect(dom.content.getAttribute("role")).toBe("rowgroup");

    for (const handler of destroyHandlers) {
      handler();
    }

    expect(dom.root.getAttribute("role")).toBeNull();
    expect(dom.content.getAttribute("role")).toBeNull();
    cleanup();
  });

  it("should remove aria-colcount on destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, destroyHandlers, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    expect(dom.root.getAttribute("aria-colcount")).toBe("3");

    for (const handler of destroyHandlers) {
      handler();
    }

    expect(dom.root.getAttribute("aria-colcount")).toBeNull();
    cleanup();
  });

  it("should remove header element on destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, destroyHandlers, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    expect(dom.root.querySelector(".vlist-table-header")).not.toBeNull();

    for (const handler of destroyHandlers) {
      handler();
    }

    expect(dom.root.querySelector(".vlist-table-header")).toBeNull();
    cleanup();
  });

  it("should reset content min-width on destroy handler", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, destroyHandlers, cleanup } = createTableMockContext();

    plugin.setup!(ctx);
    expect(dom.content.style.minWidth).not.toBe("");

    for (const handler of destroyHandlers) {
      handler();
    }

    expect(dom.content.style.minWidth).toBe("");
    cleanup();
  });

  it("should clean up via plugin.destroy() method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    // Should not throw
    plugin.destroy?.();
    cleanup();
  });
});

// =============================================================================
// table — Integration
// =============================================================================

describe("table - Integration", () => {
  it("should render cells with correct content for visible rows", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerSize: 120 });
    engineState.containerSize = 120; // ~3 visible rows

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // Should have rendered rows with cells
    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBeGreaterThan(0);

    // Check first row has correct content
    const firstRow = rows[0]!;
    const cells = firstRow.querySelectorAll(".vlist-table-cell");
    expect(cells.length).toBe(3);
    expect(cells[0]!.textContent).toBe("User 0");
    expect(cells[1]!.textContent).toBe("user0@test.com");
    expect(cells[2]!.textContent).toBe("admin");

    cleanup();
  });

  it("should only render visible rows (virtualization works)", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({
      itemCount: 10000,
      containerSize: 200,
    });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const rows = dom.content.querySelectorAll(".vlist-table-row");
    // With 200px container and 40px rows = 5 visible + 2 overscan each side ≈ 9
    // Should be MUCH less than 10000
    expect(rows.length).toBeLessThan(20);
    expect(rows.length).toBeGreaterThan(0);

    cleanup();
  });

  it("should re-render rows after updateColumns changes column count", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, methods, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // Verify 3 cells per row initially
    let firstRow = dom.content.querySelector(".vlist-table-row")!;
    expect(firstRow.querySelectorAll(".vlist-table-cell").length).toBe(3);

    // Update to 2 columns
    const updateColumns = methods.get("updateColumns") as Function;
    updateColumns([
      { key: "name", label: "Name", width: 400 },
      { key: "email", label: "Email", width: 400 },
    ]);

    // After update, rows are cleared and re-rendered with new column count.
    const rows = dom.content.querySelectorAll(".vlist-table-row");
    expect(rows.length).toBeGreaterThan(0);

    // Each row should now have exactly 2 cells
    for (const row of rows) {
      expect(row.querySelectorAll(".vlist-table-cell").length).toBe(2);
    }

    // Header should also have 2 cells
    const headerCells = dom.root.querySelectorAll(".vlist-table-header-cell");
    expect(headerCells.length).toBe(2);

    // Content width should reflect new total: 400 + 400 = 800
    expect(dom.content.style.minWidth).toBe("800px");

    cleanup();
  });

  it("should work with selection getters when selection plugin is present", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerSize: 200 });
    engineState.containerSize = 200;

    // Simulate selection plugin registering methods
    const selectedIds = new Set<string | number>([0, 2]);
    ctx.hooks.method("_getSelectedIds", () => selectedIds);
    ctx.hooks.method("_getFocusedIndex", () => 0);

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    // Row 0 should be selected and focused
    const row0 = dom.content.querySelector(".vlist-table-row[data-index='0']") as HTMLElement;
    expect(row0).not.toBeNull();
    expect(row0.classList.contains("vlist-item--selected")).toBe(true);
    expect(row0.classList.contains("vlist-item--focused")).toBe(true);

    // Row 1 should not be selected
    const row1 = dom.content.querySelector(".vlist-table-row[data-index='1']") as HTMLElement;
    if (row1) {
      expect(row1.classList.contains("vlist-item--selected")).toBe(false);
      expect(row1.classList.contains("vlist-item--focused")).toBe(false);
    }

    // Row 2 should be selected but not focused
    const row2 = dom.content.querySelector(".vlist-table-row[data-index='2']") as HTMLElement;
    if (row2) {
      expect(row2.classList.contains("vlist-item--selected")).toBe(true);
      expect(row2.classList.contains("vlist-item--focused")).toBe(false);
    }

    cleanup();
  });

  it("should add column-borders class when columnBorders is true", () => {
    const plugin = table({
      columns: testColumns,
      rowHeight: 40,
      columnBorders: true,
    });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    expect(dom.root.classList.contains("vlist--table-col-borders")).toBe(true);
    cleanup();
  });

  it("places the header before the viewport and follows a sideways scroll", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const header = dom.root.querySelector(".vlist-table-header") as HTMLElement;
    expect(header.closest(".vlist-viewport")).toBeNull();
    expect(dom.viewport.previousElementSibling).toBe(header.parentElement);
    expect((header.parentElement as HTMLElement).classList.contains("vlist-table-header-rowgroup")).toBe(true);

    Object.defineProperty(dom.viewport, "scrollLeft", { value: 50, configurable: true, writable: true });
    dom.viewport.dispatchEvent(new Event("scroll"));

    const scrollContainer = dom.root.querySelector(".vlist-table-header-scroll") as HTMLElement;
    // The stylesheet turns --vlist-table-x into the strip's translate. A
    // timeline engine leaves the variable unset and animates the strip.
    const follow = dom.root.style.getPropertyValue("--vlist-table-x");
    expect(follow === "" || follow === "50px").toBe(true);
    expect(scrollContainer.style.transform).toBe("");
    cleanup();
  });

  it("refreshes the scroll range when a resize does not change column space", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40, fillWidth: false });
    const { ctx, dom, engineState, cleanup } = createTableMockContext({ containerWidth: 400 });

    plugin.setup!(ctx);
    Object.defineProperty(dom.viewport, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(dom.viewport, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(dom.root, "clientWidth", { configurable: true, value: 415 });
    plugin.hooks!.onResize!(engineState.crossSize, 100);
    expect(dom.root.style.getPropertyValue("--vlist-table-max-x")).toBe("500px");
    expect(dom.root.style.getPropertyValue("--vlist-table-gutter")).toBe("15px");

    Object.defineProperty(dom.viewport, "clientWidth", { configurable: true, value: 385 });
    plugin.hooks!.onResize!(engineState.crossSize, 100);
    expect(dom.root.style.getPropertyValue("--vlist-table-max-x")).toBe("515px");
    expect(dom.root.style.getPropertyValue("--vlist-table-gutter")).toBe("30px");
    cleanup();
  });

  it("should restore sort indicator after updateColumns when sort is active", () => {
    const sortableColumns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200, sortable: true },
      { key: "email", label: "Email", width: 300, sortable: true },
    ];
    const plugin = table({
      columns: sortableColumns,
      rowHeight: 40,
      sort: { key: "name", direction: "desc" },
    });
    const { ctx, methods, dom, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    // Verify initial sort
    const getSort = methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };
    expect(getSort().key).toBe("name");

    // Update columns — sort indicator should be restored
    const updateColumns = methods.get("updateColumns") as Function;
    updateColumns([
      { key: "name", label: "Full Name", width: 250, sortable: true },
      { key: "email", label: "E-mail", width: 350, sortable: true },
    ]);

    // Sort state should be preserved
    expect(getSort().key).toBe("name");
    expect(getSort().direction).toBe("desc");

    // Header should show sort indicator on name column
    const headerCells = dom.root.querySelectorAll(".vlist-table-header-cell");
    const nameCell = headerCells[0] as HTMLElement;
    expect(nameCell.getAttribute("aria-sort")).toBe("descending");

    cleanup();
  });

  it("should emit column:sort when sortable header cell is clicked", () => {
    const sortableColumns: TableColumn<TestItem>[] = [
      { key: "name", label: "Name", width: 200, sortable: true },
      { key: "email", label: "Email", width: 300, sortable: true },
    ];
    const plugin = table({ columns: sortableColumns, rowHeight: 40 });
    const tableCtx = createTableMockContext();

    plugin.setup!(tableCtx.ctx);

    // Click on a sortable header cell to trigger sort
    const headerCells = tableCtx.dom.root.querySelectorAll(".vlist-table-header-cell");
    const nameHeader = headerCells[0] as HTMLElement;

    const clickEvt = new MouseEvent("click", { bubbles: true });
    nameHeader.dispatchEvent(clickEvt);

    const sortEvents = tableCtx.emitted.filter(e => e.event === "column:sort");
    expect(sortEvents.length).toBe(1);
    expect(sortEvents[0]!.payload.key).toBe("name");
    expect(sortEvents[0]!.payload.direction).toBe("asc");

    // Check getSort reflects the new state
    const getSort = tableCtx.methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };
    expect(getSort().key).toBe("name");
    expect(getSort().direction).toBe("asc");

    tableCtx.cleanup();
  });

  it("should expose _updateTableForGroups method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, engineState, cleanup } = createTableMockContext();
    engineState.containerSize = 600;

    plugin.setup!(ctx);
    ctx.render.ifNeeded();

    const updateForGroups = methods.get("_updateTableForGroups") as Function;
    expect(updateForGroups).toBeDefined();

    // Call it with a header check function
    updateForGroups(
      (item: any) => item._isGroupHeader === true,
      (key: string) => `<div class="group">${key}</div>`,
    );

    cleanup();
  });

  it("should expose _wrapTableRenderer method", () => {
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    const { ctx, methods, cleanup } = createTableMockContext();

    plugin.setup!(ctx);

    const replaceRenderer = methods.get("_wrapTableRenderer") as Function;
    expect(replaceRenderer).toBeDefined();

    // Should accept a wrapper around the current renderer
    const mockRenderer = {
      render: () => {},
      updateColumnLayout: () => {},
      clear: () => {},
      destroy: () => {},
      setGroupHeaderFn: () => {},
      updateItem: () => {},
      updateItemClasses: () => {},
      getElement: () => undefined,
    };
    expect(() => replaceRenderer(() => mockRenderer)).not.toThrow();

    cleanup();
  });
});

describe('table — physical cross-axis keyboard navigation', () => {
  for (const rtl of [false, true]) it(`${rtl ? 'RTL' : 'LTR'} column keys reach both edges with native offsets`, () => {
    const t = createTableMockContext({ containerWidth: 300 });
    t.dom.root.dir = rtl ? 'rtl' : 'ltr';
    // Happy DOM omits the browser UA rule mapping dir to inherited direction.
    t.dom.root.style.direction = t.dom.root.dir;
    let raw = 0;
    Object.defineProperty(t.dom.viewport, 'scrollLeft', {
      configurable: true, get: () => raw,
      set: (value: number) => { raw = rtl ? Math.max(-300, Math.min(0, value)) : Math.max(0, Math.min(300, value)); },
    });
    const plugin = table({ columns: testColumns, rowHeight: 40 });
    try {
      plugin.setup!(t.ctx);
      const sequence: [string, number][] = rtl
        ? [['ArrowLeft', -100], ['ArrowLeft', -300], ['ArrowRight', -100], ['ArrowRight', 0]]
        : [['ArrowRight', 200], ['ArrowRight', 300], ['ArrowLeft', 200], ['ArrowLeft', 0]];
      for (const [key, expected] of sequence) {
        const event = new KeyboardEvent('keydown', { key, cancelable: true });
        for (const handler of t.keydownHandlers) handler(event);
        expect(raw).toBe(expected);
        expect(event.defaultPrevented).toBe(true);
      }
      expect(t.engineState.scrollPosition).toBe(0);
    } finally { for (const destroy of t.destroyHandlers) destroy(); t.cleanup(); }
  });

  /** A table in a 300px viewport whose horizontal scroll is a plain number. */
  function scrollableTable(columns: TableColumn<TestItem>[], maxScroll: number) {
    const t = createTableMockContext({ containerWidth: 300 });
    let raw = 0;
    Object.defineProperty(t.dom.viewport, 'scrollLeft', {
      configurable: true, get: () => raw,
      set: (value: number) => { raw = Math.max(0, Math.min(maxScroll, value)); },
    });
    table({ columns, rowHeight: 40 }).setup!(t.ctx);
    const press = (key: string): boolean => {
      const event = new KeyboardEvent('keydown', { key, cancelable: true });
      for (const handler of t.keydownHandlers) handler(event);
      return event.defaultPrevented;
    };
    const done = (): void => { for (const destroy of t.destroyHandlers) destroy(); t.cleanup(); };
    return { press, done, scrollLeft: () => raw, scrollTo: (value: number) => { raw = value; } };
  }

  it('ArrowRight past the last column edge is left to the page instead of being swallowed', () => {
    // The last column (offset 500) is wider than the viewport, so the table can
    // scroll beyond its left edge: from there no column starts further right.
    const wide: TableColumn<TestItem>[] = [
      { key: 'name', label: 'Name', width: 200 },
      { key: 'email', label: 'Email', width: 300 },
      { key: 'role', label: 'Role', width: 400 },
    ];
    const t = scrollableTable(wide, 600);
    try {
      expect(t.press('ArrowRight')).toBe(true);
      expect(t.press('ArrowRight')).toBe(true);
      expect(t.scrollLeft()).toBe(500);
      t.scrollTo(600);

      expect(t.press('ArrowRight')).toBe(false);
      expect(t.scrollLeft()).toBe(600);

      // And ArrowLeft from there comes back to the column it was inside.
      expect(t.press('ArrowLeft')).toBe(true);
      expect(t.scrollLeft()).toBe(500);
    } finally { t.done(); }
  });

  it('ArrowLeft clears a sub-pixel leftover so the first column sits flush', () => {
    const t = scrollableTable(testColumns, 300);
    try {
      // A trackpad or a zoomed page can leave the viewport half a pixel in:
      // no column starts left of that, yet the table is not at its start.
      t.scrollTo(0.5);

      expect(t.press('ArrowLeft')).toBe(true);
      expect(t.scrollLeft()).toBe(0);

      // At the true start there is nothing left to do, and the key is not claimed.
      expect(t.press('ArrowLeft')).toBe(false);
      expect(t.scrollLeft()).toBe(0);
    } finally { t.done(); }
  });
});

// =============================================================================
// Multi-Column Sort (#20)
// =============================================================================

describe("table — multi-column sort (#20)", () => {
  const sortableCols: TableColumn<TestItem>[] = [
    { key: "name", label: "Name", width: 150, sortable: true },
    { key: "email", label: "Email", width: 200, sortable: true },
    { key: "role", label: "Role", width: 100, sortable: true },
  ];

  it("initializes from config.sort array, enables multiSort automatically, and leaves the list status liveRegion untouched", () => {
    const plugin = table({
      columns: sortableCols,
      rowHeight: 40,
      sort: [
        { key: "name", direction: "asc" },
        { key: "email", direction: "desc" },
      ],
    });
    const t = createTableMockContext();
    t.dom.liveRegion.textContent = "100 items loaded";
    plugin.setup!(t.ctx);

    const getSort = t.methods.get("getSort") as () => { key: string | null; direction: "asc" | "desc" };
    const getSorts = t.methods.get("getSorts") as () => Array<{ key: string; direction: "asc" | "desc" }>;
    const setSort = t.methods.get("setSort") as (s: any, d?: any) => void;

    expect(getSort()).toEqual({ key: "name", direction: "asc" });
    expect(getSorts()).toEqual([
      { key: "name", direction: "asc" },
      { key: "email", direction: "desc" },
    ]);

    const cells = t.dom.root.querySelectorAll<HTMLElement>(".vlist-table-header-cell");
    const sortLive = t.dom.root.querySelector<HTMLElement>('[id^="vlist-table-live-"]')!;
    expect(cells[0]!.getAttribute("aria-sort")).toBe("ascending");
    expect(cells[1]!.getAttribute("aria-sort")).toBeNull();
    expect(sortLive.textContent).toBe("sorted by Name ascending, then Email descending");
    expect(cells[1]!.getAttribute("aria-description")).toBe("sorted by Name ascending, then Email descending");
    expect(cells[1]!.getAttribute("aria-describedby")).toBe(sortLive.id);
    // List's own status liveRegion is untouched
    expect(t.dom.liveRegion.id).toBe("");
    expect(t.dom.liveRegion.textContent).toBe("100 items loaded");

    // Shift+Click works because sort was passed as an array
    cells[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(getSorts()).toHaveLength(3);

    setSort([
      { key: "role", direction: "desc" },
      { key: "name", direction: "asc" },
    ]);
    expect(getSort()).toEqual({ key: "role", direction: "desc" });
    expect(getSorts()).toEqual([
      { key: "role", direction: "desc" },
      { key: "name", direction: "asc" },
    ]);
    expect(cells[2]!.getAttribute("aria-sort")).toBe("descending");
    expect(cells[0]!.getAttribute("aria-sort")).toBeNull();
    expect(sortLive.textContent).toBe("sorted by Role descending, then Name ascending");
    expect(t.dom.liveRegion.textContent).toBe("100 items loaded");

    setSort([]);
    expect(getSort()).toEqual({ key: null, direction: "asc" });
    expect(getSorts()).toEqual([]);
    expect(cells[2]!.getAttribute("aria-sort")).toBeNull();
    expect(sortLive.textContent).toBe("");
    expect(t.dom.liveRegion.textContent).toBe("100 items loaded");

    t.cleanup();
  });

  it("handles Shift+Click and Ctrl+Click multi-sort when multiSort: true and emits sorts in column:sort", () => {
    const plugin = table({ columns: sortableCols, rowHeight: 40, multiSort: true });
    const t = createTableMockContext();
    plugin.setup!(t.ctx);

    const getSorts = t.methods.get("getSorts") as () => Array<{ key: string; direction: "asc" | "desc" }>;
    const cells = t.dom.root.querySelectorAll<HTMLElement>(".vlist-table-header-cell");

    cells[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    cells[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    cells[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));

    expect(getSorts()).toEqual([
      { key: "name", direction: "asc" },
      { key: "email", direction: "asc" },
      { key: "role", direction: "asc" },
    ]);

    const sortEvents = t.emitted.filter((e) => e.event === "column:sort");
    expect(sortEvents).toHaveLength(3);
    expect(sortEvents[2]!.payload).toEqual({
      key: "role",
      index: 2,
      direction: "asc",
      sorts: [
        { key: "name", direction: "asc" },
        { key: "email", direction: "asc" },
        { key: "role", direction: "asc" },
      ],
    });

    const sortLive = t.dom.root.querySelector<HTMLElement>('[id^="vlist-table-live-"]')!;
    expect(cells[0]!.getAttribute("aria-sort")).toBe("ascending");
    expect(cells[1]!.getAttribute("aria-sort")).toBeNull();
    expect(cells[2]!.getAttribute("aria-sort")).toBeNull();
    expect(sortLive.textContent).toBe(
      "sorted by Name ascending, then Email ascending, then Role ascending",
    );

    t.cleanup();
  });

  it("defaults multiSort to false so modifier clicks stay single-column until multiSort: true", () => {
    const plugin = table({ columns: sortableCols, rowHeight: 40 });
    const t = createTableMockContext();
    plugin.setup!(t.ctx);

    const getSorts = t.methods.get("getSorts") as () => Array<{ key: string; direction: "asc" | "desc" }>;
    const cells = t.dom.root.querySelectorAll<HTMLElement>(".vlist-table-header-cell");

    cells[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    cells[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));

    expect(getSorts()).toEqual([{ key: "email", direction: "asc" }]);
    expect(cells[0]!.getAttribute("aria-sort")).toBeNull();
    expect(cells[1]!.getAttribute("aria-sort")).toBe("ascending");

    t.cleanup();
  });
});

// =============================================================================
// Shift+ArrowLeft/Right Header Resize with columnPin() & selection() (#25)
// =============================================================================

describe("table — Shift+ArrowLeft/Right header resize (#25)", () => {
  // Serial: focus and document.activeElement are process globals.
  it.serial("Shift+ArrowLeft/Right resizes the focused header while Shift+Alt+ArrowLeft/Right pins without resizing", () => {
    const container = document.createElement("div");
    Object.defineProperty(container, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(container, "clientWidth", { value: 600, configurable: true });
    document.body.appendChild(container);

    const resizeEvents: ColumnResizeEvent[] = [];
    const pinEvents: ColumnPinEvent[] = [];
    const list = createVList<TestItem>(
      {
        container,
        items: createTestItems(10),
        item: { height: 40, template: () => "" },
      },
      [
        table({
          columns: [
            { key: "name", label: "Name", width: 200 },
            { key: "email", label: "Email", width: 250 },
            { key: "role", label: "Role", width: 150 },
          ],
          rowHeight: 40,
          features: [columnPin()],
        }),
      ],
    ) as VList<TestItem> & TableMethods<TestItem> & ColumnPinMethods;

    list.on("column:resize" as never, ((ev: ColumnResizeEvent) => resizeEvents.push(ev)) as never);
    list.on("column:pin" as never, ((ev: ColumnPinEvent) => pinEvents.push(ev)) as never);

    try {
      const cell0 = list.element.querySelector<HTMLElement>(
        '.vlist-table-header-cell[data-column-key="name"]',
      )!;
      cell0.focus();
      expect(document.activeElement).toBe(cell0);

      // Shift+ArrowRight widens column "name" by +10px and does not pin
      cell0.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowRight",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(resizeEvents).toHaveLength(1);
      expect(resizeEvents[0]).toEqual({
        key: "name",
        index: 0,
        previousWidth: 200,
        width: 210,
      });
      expect(pinEvents).toHaveLength(0);
      expect(list.getColumnPins()).toEqual({});
      expect(document.activeElement).toBe(cell0);

      // Shift+ArrowLeft narrows column "name" back to 200px and does not pin
      cell0.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(resizeEvents).toHaveLength(2);
      expect(resizeEvents[1]!.width).toBe(200);
      expect(pinEvents).toHaveLength(0);

      // Shift+Alt+ArrowRight pins column "name" to the right without resizing
      cell0.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowRight",
        shiftKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(pinEvents).toHaveLength(1);
      expect(pinEvents[0]!.key).toBe("name");
      expect(pinEvents[0]!.pin).toBe("right");
      expect(list.getColumnPins()).toEqual({ name: "right" });
      expect(resizeEvents).toHaveLength(2);
    } finally {
      list.destroy();
      container.remove();
    }
  });

  for (const mode of ["single", "multiple"] as const) {
    // Serial: focus and document.activeElement are process globals.
    it.serial(`Shift+ArrowLeft/Right on a header resizes without changing ${mode} selection, and body Shift+ArrowUp/Down range select in multiple mode stays intact`, () => {
      const container = document.createElement("div");
      Object.defineProperty(container, "clientHeight", { value: 300, configurable: true });
      Object.defineProperty(container, "clientWidth", { value: 600, configurable: true });
      document.body.appendChild(container);

      const resizeEvents: ColumnResizeEvent[] = [];
      const list = createVList<TestItem>(
        {
          container,
          items: createTestItems(10),
          item: { height: 40, template: () => "" },
        },
        [
          table({
            columns: [
              { key: "name", label: "Name", width: 200 },
              { key: "email", label: "Email", width: 300 },
              { key: "role", label: "Role", width: 100 },
            ],
            rowHeight: 40,
          }),
          selection({ mode }),
        ],
      ) as VList<TestItem> & TableMethods<TestItem> & SelectionMethods<TestItem>;

      list.on("column:resize" as never, ((ev: ColumnResizeEvent) => resizeEvents.push(ev)) as never);

      try {
        // Select row 0 in the body
        list.select(0);
        expect(list.getSelected()).toEqual([0]);

        // Focus header cell 0 and resize via Shift+ArrowRight / Shift+ArrowLeft
        const cell0 = list.element.querySelector<HTMLElement>(
          '.vlist-table-header-cell[data-column-key="name"]',
        )!;
        cell0.focus();
        expect(document.activeElement).toBe(cell0);

        cell0.dispatchEvent(new KeyboardEvent("keydown", {
          key: "ArrowRight",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }));
        expect(resizeEvents).toHaveLength(1);
        expect(resizeEvents[0]!.width).toBe(210);
        expect(list.getSelected()).toEqual([0]);
        expect(document.activeElement).toBe(cell0);

        cell0.dispatchEvent(new KeyboardEvent("keydown", {
          key: "ArrowLeft",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }));
        expect(resizeEvents).toHaveLength(2);
        expect(resizeEvents[1]!.width).toBe(200);
        expect(list.getSelected()).toEqual([0]);

        // ArrowDown returns focus from the header to the grid body
        cell0.dispatchEvent(new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }));
        expect(document.activeElement).toBe(list.element);

        if (mode === "multiple") {
          // Move row focus to row 0, then extend selection with Shift+ArrowDown and toggle back with Shift+ArrowUp
          list.element.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Home",
            bubbles: true,
            cancelable: true,
          }));
          list.element.dispatchEvent(new KeyboardEvent("keydown", {
            key: "ArrowDown",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }));
          expect(list.getSelected()).toEqual([0, 1]);

          list.element.dispatchEvent(new KeyboardEvent("keydown", {
            key: "ArrowDown",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }));
          expect(list.getSelected()).toEqual([0, 1, 2]);

          list.element.dispatchEvent(new KeyboardEvent("keydown", {
            key: "ArrowUp",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }));
          expect(list.getSelected()).toEqual([0, 2]);
          expect(resizeEvents).toHaveLength(2);
        }
      } finally {
        list.destroy();
        container.remove();
      }
    });
  }
});
