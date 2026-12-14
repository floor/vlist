/**
 * #550 — the header row and pinned cells are moved by the scroller itself.
 *
 * A table header used to follow the horizontal scroll from a JavaScript scroll
 * handler that wrote `translateX(-scrollLeft)` on the header's scroll
 * container, and pinned cells were offset by a custom property the same handler
 * wrote. The compositor scrolls the rows a frame or more before the main thread
 * applies those writes, so the header trailed the body and pinned cells
 * jiggled (issue #550). The header now sits inside the scrolling viewport as a
 * sticky row and pinned cells are sticky on the cross axis, so the scroller
 * moves them and no scroll handler writes layout.
 */

import { registerDOM, unregisterDOM } from "../../helpers/dom";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { capturePrototypeGeometry } from "../../helpers/geometry";
import { createVList } from "../../../src/core/create";
import { table } from "../../../src/plugins/table/plugin";
import { columnPin } from "../../../src/plugins/table/pin";
import type { VList } from "../../../src/core/types";
import type { VListItem } from "../../../src/types";
import type { TableColumn } from "../../../src/plugins/table/types";

let geometry: ReturnType<typeof capturePrototypeGeometry>;

beforeAll(() => {
  registerDOM();
  geometry = capturePrototypeGeometry();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    get() {
      return 300;
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    get() {
      return 400;
    },
    configurable: true,
  });
});

afterAll(() => {
  geometry.restore();
  unregisterDOM();
});
afterAll(() => geometry.assertRestored());

interface RowItem extends VListItem {
  id: number;
  A: string;
  B: string;
  C: string;
  D: string;
}

const columns: TableColumn<RowItem>[] = [
  { key: "A", label: "A", width: 120 },
  { key: "B", label: "B", width: 120 },
  { key: "C", label: "C", width: 120 },
  { key: "D", label: "D", width: 120 },
];

const makeList = (
  pins: Record<string, "left" | "right">,
  options: { padding?: number | [number, number] | [number, number, number, number] } = {},
): VList<RowItem> => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  return createVList<RowItem>(
    {
      container,
      items: Array.from({ length: 20 }, (_, id) => ({
        id,
        A: `a${id}`,
        B: `b${id}`,
        C: `c${id}`,
        D: `d${id}`,
      })),
      item: { height: 30, template: (item) => `<span>${item.A}</span>` },
      ...(options.padding === undefined ? {} : { padding: options.padding }),
    },
    [
      table<RowItem>({
        rowHeight: 30,
        columns,
        features: [columnPin({ pins })],
      }),
    ],
  );
};

const scrollContainerOf = (list: VList<RowItem>): HTMLElement =>
  list.element.querySelector<HTMLElement>(".vlist-table-header-scroll")!;

const viewportOf = (list: VList<RowItem>): HTMLElement =>
  list.element.querySelector<HTMLElement>(".vlist-viewport")!;

describe("#550 — the scroller moves the header (no JS scroll sync)", () => {
  it("writes no transform on the header scroll container when the viewport scrolls", () => {
    const list = makeList({ A: "left", D: "right" });
    const scroll = scrollContainerOf(list);
    const viewport = viewportOf(list);

    viewport.scrollLeft = 150;
    viewport.dispatchEvent(new Event("scroll"));

    expect(scroll.style.transform).toBe("");
    list.destroy();
  });

  it("keeps the header row inside the scrolling viewport", () => {
    const list = makeList({ A: "left", D: "right" });
    const header = list.element.querySelector<HTMLElement>(".vlist-table-header")!;

    expect(header.closest(".vlist-viewport")).not.toBeNull();
    list.destroy();
  });

  it("pins header and body cells with sticky offsets, not a shared custom property", () => {
    const list = makeList({ A: "left", D: "right" });
    const headerCells = [...list.element.querySelectorAll<HTMLElement>(".vlist-table-header-cell")];
    expect(headerCells[0]!.style.position).toBe("sticky");
    expect(headerCells[0]!.style.left).toBe("0px");
    expect(headerCells[3]!.style.position).toBe("sticky");
    expect(headerCells[3]!.style.right).toBe("0px");

    const row = list.element.querySelector<HTMLElement>(".vlist-table-row")!;
    const cells = [...row.children] as HTMLElement[];
    expect(cells[0]!.style.position).toBe("sticky");
    expect(cells[0]!.style.left).toBe("0px");
    expect(cells[3]!.style.position).toBe("sticky");
    expect(cells[3]!.style.right).toBe("0px");

    // The custom properties carried the JS offsets; nothing writes them now.
    expect(list.element.style.getPropertyValue("--vlist-table-pin-left")).toBe("");
    expect(list.element.style.getPropertyValue("--vlist-table-pin-right")).toBe("");
    list.destroy();
  });

  it("keeps the caller's padding below the header and in the scroll range", () => {
    // padding top 12 used to be ignored by the table renderer; the engine
    // folds it into the same start inset as the header now (#550).
    const list = makeList({}, { padding: [12, 0, 0, 0] });
    const content = list.element.querySelector<HTMLElement>(".vlist-content")!;
    const row = list.element.querySelector<HTMLElement>(".vlist-table-row")!;

    expect(row.style.transform).toBe("translateY(42px)"); // 30 header + 12 padding
    expect(content.style.height).toBe(`${20 * 30 + 30 + 12}px`);
    list.destroy();
  });

  it("starts the rows below the header and sizes the content for it", () => {
    const list = makeList({});
    const content = list.element.querySelector<HTMLElement>(".vlist-content")!;
    const row = list.element.querySelector<HTMLElement>(".vlist-table-row")!;

    // Row 0 sits under the 30px header: its transform carries the header inset.
    expect(row.style.transform).toBe("translateY(30px)");
    // Content height covers the rows and the header the scroller must cross.
    expect(content.style.height).toBe(`${20 * 30 + 30}px`);
    list.destroy();
  });
});
