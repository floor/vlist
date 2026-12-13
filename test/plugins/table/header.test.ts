/**
 * vlist - Table Header Tests
 *
 * Tests for createTableHeader: DOM setup, cell creation, sort indicators,
 * resize interaction, scroll sync, visibility, and destroy.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registerDOM, unregisterDOM } from "../../helpers/dom";
import {
  describe,
  it,
  expect,
  mock,
  beforeAll,
  afterAll,
  beforeEach,
} from "bun:test";

import { createTableHeader } from "../../../src/plugins/table/header";
import { createTableLayout } from "../../../src/plugins/table/layout";
import type { TableColumn, TableLayout } from "../../../src/plugins/table/types";
import type { VListItem } from "../../../src/types";

// =============================================================================
// DOM Setup
// =============================================================================

beforeAll(() => { registerDOM(); });
afterAll(() => { unregisterDOM(); });

// =============================================================================
// Test Types & Helpers
// =============================================================================

interface TestItem extends VListItem {
  id: number;
  name: string;
  value: number;
}

const col = (key: string, opts: Partial<TableColumn<TestItem>> = {}): TableColumn<TestItem> => ({
  key,
  label: key.charAt(0).toUpperCase() + key.slice(1),
  ...opts,
});

function createTestDOM() {
  const root = document.createElement("div");
  root.className = "vlist";
  const viewport = document.createElement("div");
  viewport.className = "vlist__viewport";
  root.appendChild(viewport);
  document.body.appendChild(root);
  return { root, viewport };
}

function createResolvedLayout(columns: TableColumn<TestItem>[], containerWidth = 600): TableLayout<TestItem> {
  const layout = createTableLayout<TestItem>(columns);
  layout.resolve(containerWidth);
  return layout;
}

// =============================================================================
// DOM Setup
// =============================================================================

describe("createTableHeader - DOM setup", () => {
  it("inserts the header row group before the viewport", () => {
    const { root, viewport } = createTestDOM();
    createTableHeader(root, viewport, 40, "vlist", mock());

    const rowgroup = viewport.previousElementSibling as HTMLElement;
    expect(root.firstChild).toBe(rowgroup);
    expect(rowgroup.getAttribute("role")).toBe("rowgroup");
    // The vertical bar starts below the header. vlist-table.css sizes the
    // row group from --vlist-table-header-height.
    expect(rowgroup.classList.contains("vlist-table-header-rowgroup")).toBe(true);
    expect(rowgroup.getAttribute("style")).toBeNull();
  });

  it("should create header row element with correct ARIA", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader(root, viewport, 40, "vlist", mock());

    expect(header.element.getAttribute("role")).toBe("row");
    expect(header.element.getAttribute("aria-rowindex")).toBe("1");
    expect(header.element.className).toBe("vlist-table-header");
  });

  it("should set header height from config", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader(root, viewport, 36, "vlist", mock());
    expect(header.element.style.height).toBe("36px");
  });

  it("should create scroll container inside header", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader(root, viewport, 40, "vlist", mock());
    const scrollContainer = header.element.firstChild as HTMLElement;
    expect(scrollContainer.className).toBe("vlist-table-header-scroll");
    expect(scrollContainer.getAttribute("role")).toBe("presentation");
  });

  it("writes no inline row-group styles; the stylesheet sizes it", () => {
    const { root, viewport } = createTestDOM();
    createTableHeader(root, viewport, 48, "vlist", mock());

    const rowgroup = viewport.previousElementSibling as HTMLElement;
    // .vlist-table-header-rowgroup in vlist-table.css reads the height that
    // plugin.ts writes as --vlist-table-header-height on the root.
    expect(rowgroup.getAttribute("style")).toBeNull();
    expect(rowgroup.style.position).toBe("");
  });

  it("should use custom class prefix", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader(root, viewport, 40, "mytable", mock());
    expect(header.element.className).toBe("mytable-table-header");
  });
});

// =============================================================================
// Cell Creation & Rebuild
// =============================================================================

describe("createTableHeader - rebuild", () => {
  it("should create cells for each column", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name"), col("value")]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect(scrollContainer.children.length).toBe(2);
  });

  it("should set columnheader role and aria-colindex on cells", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name"), col("value")]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const firstCell = scrollContainer.children[0] as HTMLElement;
    const secondCell = scrollContainer.children[1] as HTMLElement;

    expect(firstCell.getAttribute("role")).toBe("columnheader");
    expect(firstCell.getAttribute("aria-colindex")).toBe("1");
    expect(secondCell.getAttribute("aria-colindex")).toBe("2");
  });

  it("should set data-column-key on cells", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name"), col("value")]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const firstCell = scrollContainer.children[0] as HTMLElement;
    expect(firstCell.dataset.columnKey).toBe("name");
  });

  it("should render string labels as text content", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name", { label: "Full Name" })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    const content = cell.querySelector(".vlist-table-header-content") as HTMLElement;
    expect(content.textContent).toBe("Full Name");
  });

  it("should render DOM element labels by appending", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const labelEl = document.createElement("strong");
    labelEl.textContent = "Bold";

    const layout = createResolvedLayout([col("name", { label: labelEl as any })]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    const content = cell.querySelector(".vlist-table-header-content") as HTMLElement;
    expect(content.querySelector("strong")).toBeTruthy();
    expect(content.textContent).toBe("Bold");
  });

  it("should use custom header template when provided", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    const layout = createResolvedLayout([
      col("name", { header: (c) => `Custom: ${c.label}` }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const content = scrollContainer.querySelector(".vlist-table-header-content") as HTMLElement;
    expect(content.textContent).toBe("Custom: Name");
  });

  it("should use custom header template returning DOM element", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    const layout = createResolvedLayout([
      col("name", {
        header: () => {
          const el = document.createElement("em");
          el.textContent = "Italic";
          return el;
        },
      }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const content = scrollContainer.querySelector(".vlist-table-header-content") as HTMLElement;
    expect(content.querySelector("em")!.textContent).toBe("Italic");
  });

  it("should add alignment modifier class for center", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("value", { align: "center" })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    expect(cell.classList.contains("vlist-table-header-cell--center")).toBe(true);
  });

  it("should add alignment modifier class for right", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("value", { align: "right" })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    expect(cell.classList.contains("vlist-table-header-cell--right")).toBe(true);
  });

  it("should not add alignment class for left (default)", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name", { align: "left" })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    expect(cell.classList.contains("vlist-table-header-cell--center")).toBe(false);
    expect(cell.classList.contains("vlist-table-header-cell--right")).toBe(false);
  });

  it("should add sortable class and sort indicator for sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name", { sortable: true })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    expect(cell.classList.contains("vlist-table-header-cell--sortable")).toBe(true);

    const sortIndicator = cell.querySelector(".vlist-table-header-sort") as HTMLElement;
    expect(sortIndicator).toBeTruthy();
    expect(sortIndicator.getAttribute("aria-hidden")).toBe("true");
  });

  it("should not add sort indicator for non-sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name")]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    expect(cell.querySelector(".vlist-table-header-sort")).toBeNull();
  });

  it("should add resize handles for resizable columns", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200, resizable: false }),
    ]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;

    expect(cell0.querySelector(".vlist-table-header-resize")).toBeTruthy();
    // Second column is not resizable by default in the layout unless global resizable is set
    // The layout resolves resizable based on column def + global config
  });

  it("should clear existing cells on rebuild", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    const layout1 = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout1);

    const layout2 = createResolvedLayout([col("x"), col("y")]);
    header.rebuild(layout2);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect(scrollContainer.children.length).toBe(2);
  });

  it("should restore sort indicator after rebuild", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { sortable: true }),
    ]);

    header.rebuild(layout);
    header.updateSort("name", "asc");

    // Rebuild again — sort should be restored
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const sortIndicator = cell0.querySelector(".vlist-table-header-sort") as HTMLElement;
    expect(sortIndicator.textContent).toBe("\u25B2"); // ▲
  });
});

// =============================================================================
// Update (widths)
// =============================================================================

describe("createTableHeader - update", () => {
  it("should set scroll container width to layout totalWidth", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { width: 200 }),
      col("value", { width: 300 }),
    ]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect(scrollContainer.style.width).toBe(`${layout.totalWidth}px`);
  });

  it("should set individual cell widths", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { width: 200 }),
      col("value", { width: 300 }),
    ]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect((scrollContainer.children[0] as HTMLElement).style.width).toBe("200px");
    expect((scrollContainer.children[1] as HTMLElement).style.width).toBe("300px");
  });

  it("should update widths when called with new layout", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const columns = [
      col("name", { width: 200 }),
      col("value", { width: 300 }),
    ];
    const layout = createResolvedLayout(columns);

    header.rebuild(layout);

    // Resize column
    layout.resizeColumn(0, 250);
    header.update(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect((scrollContainer.children[0] as HTMLElement).style.width).toBe("250px");
  });
});

// =============================================================================
// Sort Indicators
// =============================================================================

describe("createTableHeader - sort", () => {
  it("should show ascending indicator", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { sortable: true }),
    ]);

    header.rebuild(layout);
    header.updateSort("name", "asc");

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    const indicator = cell.querySelector(".vlist-table-header-sort") as HTMLElement;

    expect(indicator.textContent).toBe("\u25B2");
    expect(indicator.style.opacity).toBe("0.7");
    expect(cell.getAttribute("aria-sort")).toBe("ascending");
  });

  it("should show descending indicator", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name", { sortable: true })]);

    header.rebuild(layout);
    header.updateSort("name", "desc");

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    const indicator = cell.querySelector(".vlist-table-header-sort") as HTMLElement;

    expect(indicator.textContent).toBe("\u25BC");
    expect(cell.getAttribute("aria-sort")).toBe("descending");
  });

  it("should clear indicator when sorting different column", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { sortable: true }),
    ]);

    header.rebuild(layout);
    header.updateSort("name", "asc");
    header.updateSort("value", "desc");

    const scrollContainer = header.element.firstChild as HTMLElement;
    const nameCell = scrollContainer.children[0] as HTMLElement;
    const valueCell = scrollContainer.children[1] as HTMLElement;

    const nameIndicator = nameCell.querySelector(".vlist-table-header-sort") as HTMLElement;
    const valueIndicator = valueCell.querySelector(".vlist-table-header-sort") as HTMLElement;

    expect(nameIndicator.textContent).toBe("");
    expect(nameIndicator.style.opacity).toBe("0");
    expect(nameCell.getAttribute("aria-sort")).toBeNull();

    expect(valueIndicator.textContent).toBe("\u25BC");
    expect(valueIndicator.style.opacity).toBe("0.7");
  });

  it("should clear all indicators when key is null", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("name", { sortable: true })]);

    header.rebuild(layout);
    header.updateSort("name", "asc");
    header.updateSort(null, "asc");

    const scrollContainer = header.element.firstChild as HTMLElement;
    const indicator = (scrollContainer.children[0] as HTMLElement).querySelector(
      ".vlist-table-header-sort",
    ) as HTMLElement;

    expect(indicator.textContent).toBe("");
    expect(indicator.style.opacity).toBe("0");
  });

  it("should handle updateSort before rebuild (no layout)", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    // Should not throw
    expect(() => header.updateSort("name", "asc")).not.toThrow();
  });
});

// =============================================================================
// No JS scroll sync (#550)
// =============================================================================

describe("createTableHeader - scroll sync", () => {
  it("records scrollLeft for the stylesheet, and clears a zero", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const scrollContainer = header.element.firstChild as HTMLElement;

    header.syncScroll(40);
    expect(root.style.getPropertyValue("--vlist-table-x")).toBe("40px");
    expect(scrollContainer.style.transform).toBe("");
    header.syncScroll(-15);
    expect(root.style.getPropertyValue("--vlist-table-x")).toBe("-15px");
    header.syncScroll(0);
    expect(root.style.getPropertyValue("--vlist-table-x")).toBe("");
  });
});

// =============================================================================
// Click Interaction (Sort)
// =============================================================================

describe("createTableHeader - click interaction", () => {
  it("should call onSort when clicking a sortable header cell", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: true })]);

    header.rebuild(layout);

    // Click the content element inside the cell
    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell = scrollContainer.children[0] as HTMLElement;
    const content = cell.querySelector(".vlist-table-header-content") as HTMLElement;

    const event = new MouseEvent("click", { bubbles: true });
    content.dispatchEvent(event);

    expect(onSort).toHaveBeenCalledWith({
      key: "name",
      index: 0,
      direction: "asc",
    });
  });

  it("should call onClick when clicking any header cell", () => {
    const { root, viewport } = createTestDOM();
    const onClick = mock(() => {});
    const header = createTableHeader<TestItem>(
      root, viewport, 40, "vlist", mock(), undefined, onClick,
    );
    const layout = createResolvedLayout([col("name")]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const content = (scrollContainer.children[0] as HTMLElement).querySelector(
      ".vlist-table-header-content",
    ) as HTMLElement;

    const event = new MouseEvent("click", { bubbles: true });
    content.dispatchEvent(event);

    expect(onClick).toHaveBeenCalled();
    const call = (onClick as any).mock.calls[0][0];
    expect(call.key).toBe("name");
    expect(call.index).toBe(0);
  });

  it("should cycle sort: asc → desc → null", () => {
    const { root, viewport } = createTestDOM();
    const sortCalls: any[] = [];
    const onSort = mock((e: any) => sortCalls.push(e));
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: true })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const content = (scrollContainer.children[0] as HTMLElement).querySelector(
      ".vlist-table-header-content",
    ) as HTMLElement;

    // First click: asc (no current sort key)
    content.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sortCalls[0].direction).toBe("asc");

    // Update internal sort state
    header.updateSort("name", "asc");

    // Second click: desc
    content.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sortCalls[1].direction).toBe("desc");

    // Update internal sort state
    header.updateSort("name", "desc");

    // Third click: null (clear)
    content.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sortCalls[2].direction).toBeNull();
  });

  it("should not emit sort for non-sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: false })]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const content = (scrollContainer.children[0] as HTMLElement).querySelector(
      ".vlist-table-header-content",
    ) as HTMLElement;
    content.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onSort).not.toHaveBeenCalled();
  });

  it("should ignore clicks on resize handles", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([
      col("name", { width: 200, sortable: true, resizable: true }),
    ]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const handle = scrollContainer.querySelector(".vlist-table-header-resize") as HTMLElement;
    handle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onSort).not.toHaveBeenCalled();
  });

  it("should handle click when no layout is set", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);

    // Click with no cells — should not throw
    const event = new MouseEvent("click", { bubbles: true });
    expect(() => header.element.dispatchEvent(event)).not.toThrow();
    expect(onSort).not.toHaveBeenCalled();
  });

  it("should still sort when the click lands on supplied non-interactive content", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const label = document.createElement("span");
    label.textContent = "Name";
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { label, sortable: true })]);

    header.rebuild(layout);

    // The stylesheet no longer makes this wrapper transparent, so a span label
    // is a real hit target; the walk-up must still reach the cell.
    label.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onSort).toHaveBeenCalledWith({ key: "name", index: 0, direction: "asc" });
  });

  it("should leave clicks on a supplied button to the button", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const onClick = mock(() => {});
    const button = document.createElement("button");
    const label = document.createElement("span");
    label.appendChild(button);
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort, onClick);
    const layout = createResolvedLayout([col("name", { label, sortable: true, resizable: true })]);

    header.rebuild(layout);

    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onSort).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("should leave Enter on a supplied button to the button", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const button = document.createElement("button");
    const label = document.createElement("span");
    label.appendChild(button);
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { label, sortable: true })]);

    header.rebuild(layout);

    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSort).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Header Content — Stylesheet
// =============================================================================

describe("createTableHeader - header content stylesheet", () => {
  it("should not disable pointer events on the content wrapper", () => {
    // JSDOM applies no stylesheets, so the rule that made supplied content
    // unreachable is asserted here; scripts/table-header-browser.mjs clicks it.
    const css = readFileSync(
      resolve(import.meta.dir, "../../../src/styles/vlist-table.css"),
      "utf8",
    );
    const rule = css.match(/\.vlist-table-header-content\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toContain("pointer-events");
  });
});

// =============================================================================
// Resize Interaction (Pointer Events)
// =============================================================================

describe("createTableHeader - resize interaction", () => {
  it("should call onResize during pointer drag on resize handle", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200 }),
    ]);

    header.rebuild(layout);

    const handle = header.element.querySelector(".vlist-table-header-resize") as HTMLElement;

    // Stub setPointerCapture/releasePointerCapture
    handle.setPointerCapture = mock(() => {});
    handle.releasePointerCapture = mock(() => {});

    // Simulate pointerdown
    const downEvent = new PointerEvent("pointerdown", {
      clientX: 200,
      bubbles: true,
      pointerId: 1,
    } as any);
    handle.dispatchEvent(downEvent);

    // Should add resizing class
    expect(root.classList.contains("vlist--col-resizing")).toBe(true);

    // Simulate pointermove with enough delta
    const moveEvent = new PointerEvent("pointermove", {
      clientX: 250,
      bubbles: true,
    } as any);
    handle.dispatchEvent(moveEvent);

    expect(onResize).toHaveBeenCalled();
    // newWidth = dragStartWidth + delta = 200 + 50 = 250
    expect((onResize as any).mock.calls[0]).toEqual([0, 250]);

    // Simulate pointerup
    const upEvent = new PointerEvent("pointerup", {
      clientX: 250,
      bubbles: true,
      pointerId: 1,
    } as any);
    handle.dispatchEvent(upEvent);

    // Should remove resizing class
    expect(root.classList.contains("vlist--col-resizing")).toBe(false);
    expect(root.style.cursor).toBe("");
  });

  it("should ignore small drags below MIN_DRAG_DELTA", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
    ]);

    header.rebuild(layout);

    const handle = header.element.querySelector(".vlist-table-header-resize") as HTMLElement;
    handle.setPointerCapture = mock(() => {});
    handle.releasePointerCapture = mock(() => {});

    handle.dispatchEvent(new PointerEvent("pointerdown", {
      clientX: 200,
      bubbles: true,
      pointerId: 1,
    } as any));

    // Move less than 1px
    handle.dispatchEvent(new PointerEvent("pointermove", {
      clientX: 200,
      bubbles: true,
    } as any));

    expect(onResize).not.toHaveBeenCalled();

    // Cleanup
    handle.dispatchEvent(new PointerEvent("pointerup", {
      clientX: 200,
      bubbles: true,
      pointerId: 1,
    } as any));
  });

  it("should ignore pointerdown on non-resize elements", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([col("name", { width: 200 })]);

    header.rebuild(layout);

    // Click on the header element itself (not a resize handle)
    const downEvent = new PointerEvent("pointerdown", {
      clientX: 100,
      bubbles: true,
    } as any);
    header.element.dispatchEvent(downEvent);

    // No resize should start — no class added
    expect(root.classList.contains("vlist--col-resizing")).toBe(false);
  });

  it("should handle pointerup when not dragging", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    // Should not throw
    expect(() => {
      const upEvent = new PointerEvent("pointerup", { bubbles: true } as any);
      header.element.dispatchEvent(upEvent);
    }).not.toThrow();
  });

  it("should add active class to handle during drag", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
    ]);

    header.rebuild(layout);

    const handle = header.element.querySelector(".vlist-table-header-resize") as HTMLElement;
    handle.setPointerCapture = mock(() => {});
    handle.releasePointerCapture = mock(() => {});

    handle.dispatchEvent(new PointerEvent("pointerdown", {
      clientX: 200,
      bubbles: true,
      pointerId: 1,
    } as any));

    expect(handle.classList.contains("vlist-table-header-resize--active")).toBe(true);

    handle.dispatchEvent(new PointerEvent("pointerup", {
      clientX: 200,
      bubbles: true,
      pointerId: 1,
    } as any));

    expect(handle.classList.contains("vlist-table-header-resize--active")).toBe(false);
  });
});

// =============================================================================
// Keyboard Navigation
// =============================================================================

describe("createTableHeader - keyboard navigation", () => {
  it("should set tabindex on header cells (first=0, rest=-1)", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    expect((scrollContainer.children[0] as HTMLElement).getAttribute("tabindex")).toBe("0");
    expect((scrollContainer.children[1] as HTMLElement).getAttribute("tabindex")).toBe("-1");
    expect((scrollContainer.children[2] as HTMLElement).getAttribute("tabindex")).toBe("-1");
  });

  it("should move focus right with ArrowRight", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;

    cell0.focus();
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));

    expect(cell0.getAttribute("tabindex")).toBe("-1");
    expect(cell1.getAttribute("tabindex")).toBe("0");
  });

  it("should move focus left with ArrowLeft", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;

    // Move right first, then left
    cell0.focus();
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));

    expect(cell0.getAttribute("tabindex")).toBe("0");
  });

  it("should not move past first cell on ArrowLeft", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;

    cell0.focus();
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));

    expect(cell0.getAttribute("tabindex")).toBe("0");
  });

  it("should not move past last cell on ArrowRight", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;

    // Move to last cell
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));

    expect(cell1.getAttribute("tabindex")).toBe("0");
  });

  it("should jump to first cell on Home", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;

    // Move to last cell first
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));

    expect(cell0.getAttribute("tabindex")).toBe("0");
  });

  it("should jump to last cell on End", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell2 = scrollContainer.children[2] as HTMLElement;

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));

    expect(cell2.getAttribute("tabindex")).toBe("0");
  });

  it("should not move focus on Alt+Home or Alt+End when columnReorder is not mounted", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;
    const cell2 = scrollContainer.children[2] as HTMLElement;

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(cell1.getAttribute("tabindex")).toBe("0");

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "End", altKey: true, bubbles: true }));
    expect(cell1.getAttribute("tabindex")).toBe("0");
    expect(cell2.getAttribute("tabindex")).toBe("-1");

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", altKey: true, bubbles: true }));
    expect(cell1.getAttribute("tabindex")).toBe("0");
    expect(cell0.getAttribute("tabindex")).toBe("-1");
  });

  it("should trigger sort on Enter for sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: true }), col("value")]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSort).toHaveBeenCalledWith({
      key: "name",
      index: 0,
      direction: "asc",
    });
  });

  it("should trigger sort on Space for sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: true })]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));

    expect(onSort).toHaveBeenCalledWith({
      key: "name",
      index: 0,
      direction: "asc",
    });
  });

  it("should cycle sort direction via keyboard: asc → desc → null", () => {
    const { root, viewport } = createTestDOM();
    const sortCalls: any[] = [];
    const onSort = mock((e: any) => sortCalls.push(e));
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: true })]);
    header.rebuild(layout);

    // First Enter: asc
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sortCalls[0].direction).toBe("asc");

    header.updateSort("name", "asc");

    // Second Enter: desc
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sortCalls[1].direction).toBe("desc");

    header.updateSort("name", "desc");

    // Third Enter: null (clear)
    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sortCalls[2].direction).toBeNull();
  });

  it("should not trigger sort on non-sortable columns", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([col("name", { sortable: false })]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSort).not.toHaveBeenCalled();
  });

  it("should resize column wider with Ctrl+ArrowRight", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200 }),
    ]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowRight",
      ctrlKey: true,
      bubbles: true,
    }));

    expect(onResize).toHaveBeenCalledWith(0, 210);
  });

  it("should resize column narrower with Ctrl+ArrowLeft", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200 }),
    ]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      ctrlKey: true,
      bubbles: true,
    }));

    expect(onResize).toHaveBeenCalledWith(0, 190);
  });

  it("should resize column wider with Shift+ArrowRight", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200 }),
    ]);
    header.rebuild(layout);

    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    header.element.dispatchEvent(event);

    expect(onResize).toHaveBeenCalledWith(0, 210);
    expect(event.defaultPrevented).toBe(true);
    header.destroy();
    root.remove();
  });

  it("should resize column narrower with Shift+ArrowLeft", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true }),
      col("value", { width: 200 }),
    ]);
    header.rebuild(layout);

    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    header.element.dispatchEvent(event);

    expect(onResize).toHaveBeenCalledWith(0, 190);
    expect(event.defaultPrevented).toBe(true);
    header.destroy();
    root.remove();
  });

  // Serial: focus and document.activeElement are process globals.
  it.serial("resizes the focused cell on Shift+ArrowLeft/Right without moving roving tabindex or document.activeElement", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock((index: number, newWidth: number) => {
      layout.resizeColumn(index, newWidth);
      header.update(layout);
    });
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("a", { width: 150, resizable: true }),
      col("b", { width: 200, resizable: true }),
      col("c", { width: 150, resizable: true }),
    ]);
    try {
      header.rebuild(layout);
      const scrollContainer = header.element.firstChild as HTMLElement;
      const cell0 = scrollContainer.children[0] as HTMLElement;
      const cell1 = scrollContainer.children[1] as HTMLElement;
      const cell2 = scrollContainer.children[2] as HTMLElement;

      cell1.focus();
      cell1.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      expect(document.activeElement).toBe(cell1);
      expect([cell0, cell1, cell2].map((c) => c.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);

      cell1.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowRight",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(onResize).toHaveBeenLastCalledWith(1, 210);
      expect(document.activeElement).toBe(cell1);
      expect([cell0, cell1, cell2].map((c) => c.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);

      cell1.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
      expect(onResize).toHaveBeenLastCalledWith(1, 200);
      expect(document.activeElement).toBe(cell1);
      expect([cell0, cell1, cell2].map((c) => c.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    } finally {
      header.destroy();
      root.remove();
    }
  });

  it("does not resize or move focus on Shift+Alt+ArrowLeft/Right when columnPin is not mounted", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("a", { width: 200, resizable: true }),
      col("b", { width: 200, resizable: true }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;

    header.element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowRight",
      shiftKey: true,
      altKey: true,
      bubbles: true,
    }));

    expect(onResize).not.toHaveBeenCalled();
    expect(cell0.getAttribute("tabindex")).toBe("0");
    expect(cell1.getAttribute("tabindex")).toBe("-1");
    header.destroy();
    root.remove();
  });

  // Serial: focus and document.activeElement are process globals.
  it.serial("leaves Shift+ArrowLeft/Right and ArrowLeft/Right to an <input> inside a header cell", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const input = document.createElement("input");
    input.type = "text";
    input.value = "filter";
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: true, header: () => input }),
      col("value", { width: 200, resizable: true }),
    ]);
    try {
      header.rebuild(layout);
      const scrollContainer = header.element.firstChild as HTMLElement;
      const cell0 = scrollContainer.children[0] as HTMLElement;
      const cell1 = scrollContainer.children[1] as HTMLElement;

      input.focus();
      expect(document.activeElement).toBe(input);

      for (const shiftKey of [true, false]) {
        for (const key of ["ArrowRight", "ArrowLeft"]) {
          const event = new KeyboardEvent("keydown", {
            key,
            shiftKey,
            bubbles: true,
            cancelable: true,
          });
          input.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(false);
        }
      }

      expect(onResize).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
      expect(cell0.getAttribute("tabindex")).toBe("0");
      expect(cell1.getAttribute("tabindex")).toBe("-1");
    } finally {
      header.destroy();
      root.remove();
    }
  });

  it("should not resize non-resizable columns", () => {
    const { root, viewport } = createTestDOM();
    const onResize = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", onResize);
    const layout = createResolvedLayout([
      col("name", { width: 200, resizable: false }),
    ]);
    header.rebuild(layout);

    header.element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowRight",
      ctrlKey: true,
      bubbles: true,
    }));

    expect(onResize).not.toHaveBeenCalled();
  });

  it("should return focus to grid body on ArrowDown", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a")]);
    header.rebuild(layout);

    root.focus = mock(() => {});

    header.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));

    expect(root.focus).toHaveBeenCalled();
  });
});

// =============================================================================
// Roving Index Follows Focus
// =============================================================================

describe("createTableHeader - roving index follows focus", () => {
  for (const columnCount of [4, 2]) {
    // Serial: focus and document.activeElement are process globals.
    it.serial(`keeps one focused tab stop after rebuilding with ${columnCount} columns`, () => {
      const { root, viewport } = createTestDOM();
      const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
      const columns = [col("a"), col("b"), col("c"), col("d")];
      const layout = createResolvedLayout(columns);
      const getCells = () => Array.from(
        header.element.querySelectorAll<HTMLElement>('[role="columnheader"]'),
      );
      const clickCell = (cell: HTMLElement) => {
        // The DOM shim does not perform mousedown's default focus action.
        cell.focus();
        cell.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      };

      try {
        header.rebuild(layout);
        clickCell(getCells()[3]!);
        expect(getCells().map((cell) => cell.getAttribute("tabindex")))
          .toEqual(["-1", "-1", "-1", "0"]);

        // The same layout update and header rebuild used by updateColumns().
        expect(() => {
          layout.updateColumns(columns.slice(0, columnCount));
          layout.resolve(600);
          header.rebuild(layout);
        }).not.toThrow();
        const cells = getCells();
        expect(cells.map((cell) => cell.getAttribute("tabindex")))
          .toEqual(columnCount === 4 ? ["0", "-1", "-1", "-1"] : ["0", "-1"]);

        expect(() => clickCell(cells[1]!)).not.toThrow();
        expect(document.activeElement === cells[1]!).toBe(true);
        const tabStops = cells.filter((cell) => cell.getAttribute("tabindex") === "0");
        expect(tabStops).toHaveLength(1);
        expect(document.activeElement === tabStops[0]!).toBe(true);
      } finally {
        header.destroy();
        root.remove();
      }
    });
  }

  // The roving index is what Enter, Space and Ctrl+Arrow act on. Only the
  // arrow keys moved it; a browser click focuses the clicked cell (it carries
  // tabindex) and left the index on the cell the arrows were last on (#348).

  it("sorts the cell a click focused, not the roving cell", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { sortable: true }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const valueCell = scrollContainer.children[1] as HTMLElement;
    const content = valueCell.querySelector(".vlist-table-header-content") as HTMLElement;

    // A real click sorts the column; the browser then focuses the cell
    // (mousedown's default action), which JSDOM does not perform.
    content.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    valueCell.focus();
    header.updateSort("value", "asc"); // what the plugin does on column:sort
    expect(onSort).toHaveBeenLastCalledWith({ key: "value", index: 1, direction: "asc" });

    valueCell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(onSort).toHaveBeenLastCalledWith({ key: "value", index: 1, direction: "desc" });
    // One tab stop in the header, on the focused cell.
    expect((scrollContainer.children[0] as HTMLElement).getAttribute("tabindex")).toBe("-1");
    expect(valueCell.getAttribute("tabindex")).toBe("0");
  });

  // Serial: reads document.activeElement, which is one per process.
  it.serial("continues arrow navigation from the cell a click focused", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([col("a"), col("b"), col("c")]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cellB = scrollContainer.children[1] as HTMLElement;
    const cellC = scrollContainer.children[2] as HTMLElement;

    cellB.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    cellB.focus();

    // ArrowRight goes to c, b's neighbour. With the index left behind it went
    // to b, the neighbour of the cell the arrows were last on.
    cellB.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement === cellC).toBe(true);
    expect(cellC.getAttribute("tabindex")).toBe("0");
    expect(cellB.getAttribute("tabindex")).toBe("-1");

    cellC.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(document.activeElement === cellB).toBe(true);
    expect(cellB.getAttribute("tabindex")).toBe("0");
  });

  it("follows a programmatic focus() to that cell", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { sortable: true }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const valueCell = scrollContainer.children[1] as HTMLElement;

    valueCell.focus();

    expect((scrollContainer.children[0] as HTMLElement).getAttribute("tabindex")).toBe("-1");
    expect(valueCell.getAttribute("tabindex")).toBe("0");

    valueCell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSort).toHaveBeenCalledWith({ key: "value", index: 1, direction: "asc" });
  });

  it("moves the tab stop into the cell a label's control takes focus in", () => {
    const { root, viewport } = createTestDOM();
    const onSort = mock(() => {});
    const button = document.createElement("button");
    const label = document.createElement("span");
    label.appendChild(button);
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort);
    const layout = createResolvedLayout([
      col("name", { sortable: true }),
      col("value", { label, sortable: true }),
    ]);
    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;

    // Clicking a supplied button focuses it, never the cell, but the header's
    // one tab stop must still be the cell it lives in.
    button.focus();

    expect((scrollContainer.children[0] as HTMLElement).getAttribute("tabindex")).toBe("-1");
    expect((scrollContainer.children[1] as HTMLElement).getAttribute("tabindex")).toBe("0");

    // The control still owns its own keys.
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSort).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Visibility
// =============================================================================

describe("createTableHeader - visibility", () => {
  it("should hide the header", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    header.hide();
    expect(header.element.style.display).toBe("none");
  });

  it("should show the header after hiding", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    header.hide();
    header.show();
    expect(header.element.style.display).toBe("");
  });

  it("should not re-show if already visible", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    // Already visible by default — show should be a no-op
    header.show();
    expect(header.element.style.display).toBe("");
  });

  it("should not re-hide if already hidden", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    header.hide();
    header.hide(); // Should be a no-op
    expect(header.element.style.display).toBe("none");
  });
});

// =============================================================================
// Destroy
// =============================================================================

describe("createTableHeader - destroy", () => {
  it("should remove the rowgroup from DOM", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    const rowgroup = viewport.previousElementSibling as HTMLElement;
    expect(rowgroup.getAttribute("role")).toBe("rowgroup");

    header.destroy();

    // Rowgroup should be removed
    expect(root.querySelector("[role='rowgroup']")).toBeNull();
  });

  it("removes the header row group from the root on destroy", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());

    expect(root.querySelector('[role="rowgroup"]')).not.toBeNull();
    expect(viewport.querySelector('[role="rowgroup"]')).toBeNull();

    header.destroy();

    expect(root.querySelector('[role="rowgroup"]')).toBeNull();
  });
});

// =============================================================================
// Multi-Column Sort (#20)
// =============================================================================

describe("createTableHeader - multi-column sort (#20)", () => {
  it("renders indicators, priority badges, primary-only aria-sort, polite live region, and accessible description", () => {
    const { root, viewport } = createTestDOM();
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { label: "Name", sortable: true }),
      col("value", { label: "Date", sortable: true }),
      col("id", { label: "ID", sortable: true }),
    ]);

    header.rebuild(layout);
    header.updateSort([
      { key: "name", direction: "asc" },
      { key: "value", direction: "desc" },
    ]);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;
    const cell2 = scrollContainer.children[2] as HTMLElement;
    const ind0 = cell0.querySelector(".vlist-table-header-sort") as HTMLElement;
    const ind1 = cell1.querySelector(".vlist-table-header-sort") as HTMLElement;
    const ind2 = cell2.querySelector(".vlist-table-header-sort") as HTMLElement;

    expect(ind0.textContent).toBe("\u25B2");
    expect(ind0.dataset.sortPriority).toBe("1");
    expect(ind1.textContent).toBe("\u25BC");
    expect(ind1.dataset.sortPriority).toBe("2");
    expect(ind2.textContent).toBe("");
    expect(ind2.dataset.sortPriority).toBeUndefined();

    // WAI-ARIA 1.2: aria-sort on primary column only
    expect(cell0.getAttribute("aria-sort")).toBe("ascending");
    expect(cell1.getAttribute("aria-sort")).toBeNull();
    expect(cell2.getAttribute("aria-sort")).toBeNull();

    // Secondary keys announced via header-owned polite live region + accessible description
    const expectedDesc = "sorted by Name ascending, then Date descending";
    const live = root.querySelector('[id^="vlist-table-live-"]') as HTMLElement;
    expect(live).not.toBeNull();
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe(expectedDesc);
    expect(header.element.getAttribute("aria-description")).toBe(expectedDesc);
    expect(header.element.getAttribute("aria-describedby")).toBe(live.id);
    expect(cell1.getAttribute("aria-description")).toBe(expectedDesc);
    expect(cell1.getAttribute("aria-describedby")).toBe(live.id);
    expect(cell0.getAttribute("aria-description")).toBeNull();

    // Reducing back to 1 column clears priority badges and secondary description
    header.updateSort([{ key: "name", direction: "asc" }]);
    expect(ind0.dataset.sortPriority).toBeUndefined();
    expect(ind1.dataset.sortPriority).toBeUndefined();
    expect(live.textContent).toBe("");
    expect(header.element.getAttribute("aria-description")).toBeNull();
    expect(cell1.getAttribute("aria-description")).toBeNull();

    header.destroy();
    root.remove();
  });

  it("does not overwrite or clear the list's own status live region and gives each table on a page a unique live region id", () => {
    const { root: root1 } = createTestDOM();
    const { root: root2 } = createTestDOM();
    // Simulate the list's own status region created by createDOMStructure in core/dom.ts
    const listStatus = document.createElement("div");
    listStatus.className = "vlist-live";
    listStatus.setAttribute("aria-live", "polite");
    listStatus.setAttribute("aria-atomic", "true");
    listStatus.setAttribute("role", "status");
    listStatus.textContent = "Row 1 of 50 selected";
    root1.appendChild(listStatus);

    const viewport1 = document.createElement("div");
    viewport1.className = "vlist-viewport";
    root1.appendChild(viewport1);
    const viewport2 = document.createElement("div");
    viewport2.className = "vlist-viewport";
    root2.appendChild(viewport2);
    const header1 = createTableHeader<TestItem>(root1, viewport1, 40, "vlist", mock());
    const header2 = createTableHeader<TestItem>(root2, viewport2, 40, "vlist", mock());
    const layout = createResolvedLayout([
      col("name", { label: "Name", sortable: true }),
      col("value", { label: "Date", sortable: true }),
    ]);
    header1.rebuild(layout);
    header2.rebuild(layout);

    header1.updateSort([
      { key: "name", direction: "asc" },
      { key: "value", direction: "desc" },
    ]);
    header2.updateSort([
      { key: "value", direction: "asc" },
      { key: "name", direction: "desc" },
    ]);

    const id1 = header1.element.getAttribute("aria-describedby")!;
    const id2 = header2.element.getAttribute("aria-describedby")!;
    expect(id1).toMatch(/^vlist-table-live-\d+$/);
    expect(id2).toMatch(/^vlist-table-live-\d+$/);
    expect(id1).not.toBe(id2);

    const sortLive1 = document.getElementById(id1) as HTMLElement;
    const sortLive2 = document.getElementById(id2) as HTMLElement;
    expect(sortLive1).not.toBeNull();
    expect(sortLive2).not.toBeNull();
    expect(sortLive1).not.toBe(listStatus);
    expect(sortLive1.textContent).toBe("sorted by Name ascending, then Date descending");
    expect(sortLive2.textContent).toBe("sorted by Date ascending, then Name descending");
    expect(listStatus.id).toBe("");
    expect(listStatus.textContent).toBe("Row 1 of 50 selected");

    header1.updateSort([{ key: "name", direction: "asc" }]);
    expect(sortLive1.textContent).toBe("");
    expect(sortLive2.textContent).toBe("sorted by Date ascending, then Name descending");
    expect(listStatus.textContent).toBe("Row 1 of 50 selected");

    header1.destroy();
    header2.destroy();
    root1.remove();
    root2.remove();
  });

  it("Shift+Click, Ctrl+Click, Meta+Click, and Shift+Enter append, flip in place, and remove secondary sorts when multiSort is true", () => {
    const { root, viewport } = createTestDOM();
    const sortCalls: any[] = [];
    const onSort = mock((e: any) => {
      sortCalls.push(e);
      header.updateSort(e.sorts ?? (e.direction ? [{ key: e.key, direction: e.direction }] : []));
    });
    const header = createTableHeader<TestItem>(root, viewport, 40, "vlist", mock(), onSort, undefined, true);
    const layout = createResolvedLayout([
      col("name", { label: "Name", sortable: true }),
      col("value", { label: "Value", sortable: true }),
      col("id", { label: "ID", sortable: true }),
    ]);

    header.rebuild(layout);

    const scrollContainer = header.element.firstChild as HTMLElement;
    const cell0 = scrollContainer.children[0] as HTMLElement;
    const cell1 = scrollContainer.children[1] as HTMLElement;
    const cell2 = scrollContainer.children[2] as HTMLElement;

    // 1. Plain click on Name -> primary sort asc
    cell0.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sortCalls[0]).toEqual({ key: "name", index: 0, direction: "asc" });

    // 2. Shift+Click on Value -> appended as secondary sort asc
    cell1.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(sortCalls[1]).toEqual({
      key: "value",
      index: 1,
      direction: "asc",
      sorts: [
        { key: "name", direction: "asc" },
        { key: "value", direction: "asc" },
      ],
    });

    // 3. Ctrl+Click on ID -> appended as tertiary sort asc
    cell2.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    expect(sortCalls[2].sorts).toEqual([
      { key: "name", direction: "asc" },
      { key: "value", direction: "asc" },
      { key: "id", direction: "asc" },
    ]);

    // 4. Meta+Click on Value -> flips Value in place to desc (keeps priority 2)
    cell1.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    expect(sortCalls[3]).toEqual({
      key: "value",
      index: 1,
      direction: "desc",
      sorts: [
        { key: "name", direction: "asc" },
        { key: "value", direction: "desc" },
        { key: "id", direction: "asc" },
      ],
    });

    // 5. Shift+Click on Value again -> removes Value, ID shifts up to priority 2
    cell1.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(sortCalls[4]).toEqual({
      key: "value",
      index: 1,
      direction: null,
      sorts: [
        { key: "name", direction: "asc" },
        { key: "id", direction: "asc" },
      ],
    });

    // 6. Shift+Enter on focused cell2 (ID) -> flips ID to desc via keyboard
    cell2.focus();
    cell2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(sortCalls[5]).toEqual({
      key: "id",
      index: 2,
      direction: "desc",
      sorts: [
        { key: "name", direction: "asc" },
        { key: "id", direction: "desc" },
      ],
    });

    // 7. Plain click on Value -> resets multi-sort to single primary sort on Value
    cell1.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sortCalls[6]).toEqual({
      key: "value",
      index: 1,
      direction: "asc",
      sorts: [{ key: "value", direction: "asc" }],
    });

    header.destroy();
    root.remove();
  });
});
