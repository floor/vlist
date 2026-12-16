/**
 * isDisabled on selection(): a disabled item is never selected or made the
 * active option. The predicate runs on the attempt, not while scrolling.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../../helpers/dom";
import { capturePrototypeGeometry } from "../../helpers/geometry";
import { createTestItems, createContainer, simpleTemplate } from "../../helpers/factory";
import type { TestItem } from "../../helpers/factory";
import { createVList } from "../../../src/core/create";
import type { VList } from "../../../src/core/types";
import type { VListAdapter } from "../../../src/types";
import { selection } from "../../../src/plugins/selection";
import { grid } from "../../../src/plugins/grid";
import { masonry } from "../../../src/plugins/masonry";
import { data } from "../../../src/plugins/data";
import { search } from "../../../src/plugins/search";
import { transition } from "../../../src/plugins/transition";

beforeAll(() => {
  setupDOM();
  if (typeof HTMLElement.prototype.animate !== "function") {
    HTMLElement.prototype.animate = function () {
      const finished = Promise.resolve({} as Animation);
      return { playState: "finished", finished, cancel() {} } as unknown as Animation;
    };
  }
});
afterAll(() => teardownDOM());

let geometry: ReturnType<typeof capturePrototypeGeometry>;

beforeAll(() => {
  geometry = capturePrototypeGeometry();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    get() { return 500; },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    get() { return 300; },
    configurable: true,
  });
});
afterAll(() => geometry.restore());
afterAll(() => geometry.assertRestored());

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

type Selectable = VList<TestItem> & {
  select(...ids: number[]): void;
  toggleSelect(id: number): void;
  selectAll(): void;
  getSelected(): number[];
  selectNext(): void;
};

function mount(
  isDisabled: (item: TestItem, index: number) => boolean,
  mode: "single" | "multiple" = "multiple",
  initial?: number[],
) {
  const container = createContainer({ width: 300, height: 500 });
  const items = createTestItems(20);
  const list = createVList<TestItem>(
    { container, items, item: { height: 40, template: simpleTemplate } },
    [selection<TestItem>({ mode, isDisabled, ...(initial !== undefined ? { initial } : {}) })],
  ) as Selectable;
  return { container, list, items };
}

function content(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".vlist-content")!;
}

function row(container: HTMLElement, index: number): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-index="${index}"]`);
  if (!el) throw new Error(`no row ${index}`);
  return el;
}

function active(container: HTMLElement): string | null {
  return content(container).getAttribute("aria-activedescendant");
}

function press(container: HTMLElement, key: string, init: KeyboardEventInit = {}): void {
  content(container).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
}

function click(container: HTMLElement, index: number, init: MouseEventInit = {}): void {
  row(container, index).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
}

const skipOne = (item: TestItem, index: number): boolean => index === 1;

describe("selection isDisabled", () => {
  it("does not select or activate a disabled row on click, and does select its neighbour", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    click(container, 1);
    expect(list.getSelected()).not.toContain(2);
    expect(row(container, 1).getAttribute("aria-selected")).toBeNull();
    expect(active(container)).not.toBe(row(container, 1).id);

    click(container, 0);
    expect(list.getSelected()).toContain(1);
    expect(row(container, 0).getAttribute("aria-selected")).toBe("true");

    list.destroy();
    container.remove();
  });

  it("skips a disabled row on ArrowDown and ArrowUp", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 0).id);
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 2).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 0).id);
    expect(list.getSelected()).not.toContain(2);

    list.destroy();
    container.remove();
  });

  it("skips a disabled row on Home and End", async () => {
    const { container, list } = mount((_item, index) => index === 0 || index === 19);
    await flush();

    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 1).id);
    press(container, "End");
    expect(active(container)).toBe(row(container, 18).id);
    press(container, "Home");
    expect(active(container)).toBe(row(container, 1).id);

    list.destroy();
    container.remove();
  });

  it("skips a disabled row on PageDown and PageUp", async () => {
    // 500px viewport, 40px rows: a page is 12 rows. Index 12 is the landing spot.
    const { container, list } = mount((item, index) => index === 12);
    await flush();

    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 0).id);
    press(container, "PageDown");
    expect(active(container)).toBe(row(container, 13).id);
    // A page is 12 rows, so PageUp from 13 lands on 1, not on the disabled 12.
    press(container, "PageUp");
    expect(active(container)).toBe(row(container, 1).id);

    list.destroy();
    container.remove();
  });

  it("omits a disabled row from a shift-click range", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    click(container, 0);
    click(container, 3, { shiftKey: true });
    const selected = list.getSelected();
    expect(selected).toContain(1);
    expect(selected).toContain(3);
    expect(selected).toContain(4);
    expect(selected).not.toContain(2);

    list.destroy();
    container.remove();
  });

  it("omits a disabled row from selectAll, select, and toggleSelect", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    list.select(2);
    expect(list.getSelected()).not.toContain(2);
    list.select(1);
    expect(list.getSelected()).toContain(1);
    list.toggleSelect(2);
    expect(list.getSelected()).not.toContain(2);
    list.selectAll();
    const selected = list.getSelected();
    expect(selected).toContain(1);
    expect(selected).toContain(3);
    expect(selected).not.toContain(2);
    expect(selected.length).toBe(19);

    list.destroy();
    container.remove();
  });

  it("skips a disabled row in selectNext", async () => {
    const { container, list } = mount(skipOne, "single");
    await flush();

    press(container, "ArrowDown");
    list.selectNext();
    expect(list.getSelected()).toEqual([3]);
    expect(active(container)).toBe(row(container, 2).id);

    list.destroy();
    container.remove();
  });

  it("drops a disabled id from the initial selection and keeps an enabled one", async () => {
    const { container, list } = mount(skipOne, "multiple", [1, 2]);
    await flush();

    expect(list.getSelected()).toContain(1);
    expect(list.getSelected()).not.toContain(2);

    list.destroy();
    container.remove();
  });

  it("selects and activates nothing when every item is disabled", async () => {
    const { container, list } = mount(() => true);
    await flush();

    list.select(1);
    list.selectAll();
    press(container, "ArrowDown");
    press(container, "Home");
    press(container, "End");
    click(container, 0);
    expect(list.getSelected()).toEqual([]);
    expect(active(container)).toBeNull();
    expect(row(container, 0).getAttribute("aria-selected")).toBeNull();

    list.destroy();
    container.remove();
  });

  // Serial: temporarily wraps Set.prototype.has to count placeholder string allocations during scroll.
  it.serial("does not call the predicate or allocate placeholder keys while scrolling with a selection", async () => {
    let calls = 0;
    const { container, list } = mount((item, index) => {
      calls += 1;
      return index === 1;
    });
    await flush();

    list.select(1);
    await flush();
    const before = calls;

    let placeholderLookups = 0;
    const origHas = Set.prototype.has;
    Set.prototype.has = function (value: unknown) {
      if (typeof value === "string" && value.startsWith("__placeholder_")) placeholderLookups += 1;
      return origHas.call(this, value);
    };
    try {
      list.scrollToIndex(15);
      await flush();
      list.scrollToIndex(0);
      await flush();
    } finally {
      Set.prototype.has = origHas;
    }
    expect(calls).toBe(before);
    expect(placeholderLookups).toBe(0);

    list.select(3);
    expect(calls).toBeGreaterThan(before);

    list.destroy();
    container.remove();
  });

  it("does not call the predicate on a key that does not navigate", async () => {
    let calls = 0;
    const { container, list } = mount((_item, index) => {
      calls += 1;
      return index === 1;
    });
    await flush();

    press(container, "ArrowDown");
    const before = calls;
    expect(before).toBeGreaterThan(0);

    press(container, "Tab");
    press(container, "Shift");
    press(container, "Escape");
    expect(calls).toBe(before);

    list.destroy();
    container.remove();
  });

  it("does not focus or announce a disabled id from _focusById", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(20);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [
        selection<TestItem>({ mode: "multiple", isDisabled: skipOne }),
        {
          name: "probe",
          priority: 60,
          setup(ctx) {
            ctx.hooks.method("focusById", (id: number, keyboard?: boolean): void => {
              (ctx.hooks.get("_focusById") as (id: number, keyboard?: boolean) => void)(id, keyboard);
            });
          },
        },
      ],
    ) as Selectable & { focusById(id: number, keyboard?: boolean): void };
    await flush();
    let emitted = 0;
    list.on("focus:change", () => { emitted += 1; });

    list.focusById(2, true);
    expect(emitted).toBe(0);
    expect(active(container)).toBeNull();

    list.focusById(1, true);
    expect(emitted).toBe(1);
    expect(active(container)).toBe(row(container, 0).id);

    list.destroy();
    container.remove();
  });

  it("does not extend a selection when Shift+Arrow leaves no enabled row", async () => {
    let block = false;
    const { container, list } = mount(() => block);
    await flush();

    press(container, "ArrowDown");
    block = true;
    let emitted = 0;
    list.on("selection:change", () => { emitted += 1; });
    press(container, "ArrowDown", { shiftKey: true });
    expect(emitted).toBe(0);
    expect(list.getSelected()).toEqual([]);
    expect(active(container)).toBeNull();

    list.destroy();
    container.remove();
  });

  it("selects only enabled rows on Ctrl+A, and clears them on the next Ctrl+A", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    press(container, "a", { ctrlKey: true });
    const selected = list.getSelected();
    expect(selected).not.toContain(2);
    expect(selected.length).toBe(19);

    press(container, "a", { ctrlKey: true });
    expect(list.getSelected()).toEqual([]);

    list.destroy();
    container.remove();
  });

  it("continues down the same grid column when the cell below is disabled", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(12);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [grid({ columns: 3 }), selection<TestItem>({ isDisabled: (_item, index) => index === 3 })],
    );
    await flush();

    press(container, "Home");
    expect(active(container)).toBe(row(container, 0).id);
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 6).id);
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 9).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 6).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 0).id);

    list.destroy();
    container.remove();
  });

  it("keeps the column when PageDown lands on a disabled cell", async () => {
    // 500px viewport, 40px rows, 3 columns: a page is 12 rows, so PageDown from
    // column 0 lands on index 36. That cell is disabled; the next cell in the
    // column is 39, not the neighbour at 37.
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(48);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [grid({ columns: 3 }), selection<TestItem>({ isDisabled: (_item, index) => index === 36 })],
    );
    await flush();

    press(container, "Home");
    press(container, "PageDown");
    expect(active(container)).toBe(row(container, 39).id);

    list.destroy();
    container.remove();
  });

  it("refuses a disabled id from select, toggleSelect, and initial under data()", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const reads: Array<() => void> = [];
    const adapter: VListAdapter<TestItem> = {
      read: ({ offset, limit }) => new Promise((resolve) => {
        reads.push(() => {
          const loaded: TestItem[] = Array.from({ length: limit }, (_, i) => ({
            id: offset + i + 1,
            name: `Item ${offset + i + 1}`,
            value: offset + i + 1,
          }));
          resolve({ items: loaded, total: 5, hasMore: false });
        });
      }),
    };
    const list = createVList<TestItem>(
      { container, item: { height: 40, template: simpleTemplate } },
      [
        data<TestItem>({ adapter, total: 5, storage: { chunkSize: 5 } }),
        selection<TestItem>({ mode: "multiple", initial: [2], isDisabled: (item) => item.id === 2 }),
      ],
    ) as Selectable;
    await flush();
    reads[0]!();
    await flush();

    expect(list.getSelected()).not.toContain(2);
    list.select(2);
    expect(list.getSelected()).not.toContain(2);
    list.toggleSelect(2);
    expect(list.getSelected()).not.toContain(2);
    list.select(1);
    expect(list.getSelected()).toContain(1);

    list.destroy();
    container.remove();
  });

  it("does not claim a placeholder whose loaded row is disabled", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const reads: Array<() => void> = [];
    const adapter: VListAdapter<TestItem> = {
      read: ({ offset, limit }) => new Promise((resolve) => {
        reads.push(() => {
          const loaded: TestItem[] = Array.from({ length: limit }, (_, i) => ({
            id: offset + i + 1,
            name: `Item ${offset + i + 1}`,
            value: offset + i + 1,
          }));
          resolve({ items: loaded, total: 5, hasMore: false });
        });
      }),
    };
    const list = createVList<TestItem>(
      { container, item: { height: 40, template: simpleTemplate } },
      [
        data<TestItem>({ adapter, total: 5, storage: { chunkSize: 5 } }),
        selection<TestItem>({ mode: "multiple", isDisabled: (item) => item.id === 2 }),
      ],
    ) as Selectable;
    await flush();

    list.selectAll();
    const before = list.getSelected() as Array<string | number>;
    expect(before).toContain("__placeholder_1");

    reads[0]!();
    await flush();

    const selected = list.getSelected() as Array<string | number>;
    expect(selected).not.toContain(2);
    expect(selected).not.toContain("__placeholder_1");
    expect(selected).toContain(1);
    expect(selected).toContain(3);

    list.destroy();
    container.remove();
  });

  it("does not latch hook resolution in setup when initial + isDisabled pair with search()", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(10);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [
        selection<TestItem>({ mode: "multiple", initial: [1], isDisabled: (it) => it.id === 2 }),
        search<TestItem>({ mode: "filter", field: "name" }),
      ],
    ) as Selectable & { setQuery(q: string): void };
    await flush();

    list.setQuery("Item 5");
    await flush();

    click(container, 0);
    expect(list.getSelected()).toContain(5);

    list.destroy();
    container.remove();
  });

  it("skips a disabled row in the visual arrow direction when reverse is true", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(6);
    const list = createVList<TestItem>(
      { container, items, reverse: true, item: { height: 40, template: simpleTemplate } },
      [selection<TestItem>({ mode: "single", isDisabled: (_it, i) => i === 2 })],
    ) as Selectable;
    await flush();

    // In reverse mode, moveFocus negates ArrowUp (-1 -> +1) and ArrowDown (+1 -> -1).
    // Focus index 1 (via End -> 5, or Home -> 0 then ArrowUp -> 1):
    press(container, "Home");
    expect(active(container)).toBe(row(container, 0).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 1).id);
    // ArrowUp moves toward higher indices (+1); index 2 is disabled, so skip to 3 (not back to 1).
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 3).id);
    // ArrowDown moves toward lower indices (-1); index 2 is disabled, so skip to 1 (not back to 3).
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 1).id);

    list.destroy();
    container.remove();
  });

  // Serial: shares document.activeElement with other focus-owning tests.
  it.serial("moves focus to nearest enabled row when transition() removes focused row onto a disabled neighbour", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(5);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [
        selection<TestItem>({ mode: "single", isDisabled: (it) => it.id === 4 }),
        transition<TestItem>({ remove: { duration: 10 } }),
      ],
    ) as Selectable & { removeItem(id: number): boolean };
    await flush();

    content(container).focus();
    press(container, "End");
    expect(active(container)).toBe(row(container, 4).id);

    list.removeItem(5);
    await flush();

    // Row 3 (id 4) is disabled; focus must land on enabled row 2 (id 3), not null or disabled row 3.
    expect(active(container)).toBe(row(container, 2).id);

    list.destroy();
    container.remove();
  });

  it("stays in the same masonry lane when ArrowDown skips disabled items", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(12);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [
        masonry({ columns: 3 }),
        selection<TestItem>({ isDisabled: (_item, index) => index === 3 || index === 6 }),
      ],
    );
    await flush();

    click(container, 0);
    // Lane 0 holds 0, 3, 6, 9; with 3 and 6 disabled, ArrowDown must land on 9 (not 4).
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 9).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 0).id);

    list.destroy();
    container.remove();
  });

  it("steps one masonry lane row on PageDown onto a disabled cell and handles ArrowLeft/Right and Home/End", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(60);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [
        masonry({ columns: 3 }),
        selection<TestItem>({ isDisabled: (_item, index) => index === 0 || index === 1 || index === 4 || index === 39 || index === 59 }),
      ],
    );
    await flush();

    // ArrowRight/ArrowLeft across disabled index 4 in the same row.
    click(container, 3);
    press(container, "ArrowRight");
    expect(active(container)).toBe(row(container, 5).id);
    press(container, "ArrowLeft");
    expect(active(container)).toBe(row(container, 3).id);

    // From index 3 (lane 0, pos 1), PageDown jumps 12 rows to index 39 (disabled).
    // Retry must step one row in lane 0 to 42, not jump another full page to 57.
    press(container, "PageDown");
    expect(active(container)).toBe(row(container, 42).id);

    // Home skips disabled 0 and 1 to land on 2; End skips disabled 59 to land on 58.
    press(container, "Home");
    expect(active(container)).toBe(row(container, 2).id);
    press(container, "End");
    expect(active(container)).toBe(row(container, 58).id);

    list.destroy();
    container.remove();
  });
});
