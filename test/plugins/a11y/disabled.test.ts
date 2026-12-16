/**
 * isDisabled on a11y(): the same skip as selection(). A disabled item is
 * never selected or made the active option. The predicate runs on the
 * attempt, not while scrolling.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../../helpers/dom";
import { capturePrototypeGeometry } from "../../helpers/geometry";
import { createTestItems, createContainer, simpleTemplate } from "../../helpers/factory";
import type { TestItem } from "../../helpers/factory";
import { createVList } from "../../../src/core/create";
import { a11y } from "../../../src/plugins/a11y";
import { grid } from "../../../src/plugins/grid";
import { masonry } from "../../../src/plugins/masonry";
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

function mount(isDisabled: (item: TestItem, index: number) => boolean) {
  const container = createContainer({ width: 300, height: 500 });
  const items = createTestItems(20);
  const list = createVList<TestItem>(
    { container, items, item: { height: 40, template: simpleTemplate } },
    [a11y<TestItem>({ isDisabled })],
  );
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

function press(container: HTMLElement, key: string): void {
  content(container).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

function click(container: HTMLElement, index: number): void {
  row(container, index).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

const skipOne = (_item: TestItem, index: number): boolean => index === 1;

describe("a11y isDisabled", () => {
  it("does not select or activate a disabled row on click, and does select its neighbour", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    click(container, 1);
    expect(row(container, 1).getAttribute("aria-selected")).toBeNull();
    expect(active(container)).not.toBe(row(container, 1).id);

    click(container, 0);
    expect(row(container, 0).getAttribute("aria-selected")).toBe("true");
    expect(active(container)).toBe(row(container, 0).id);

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
    expect(row(container, 1).getAttribute("aria-selected")).toBeNull();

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
    const { container, list } = mount((_item, index) => index === 12);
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

  it("Enter selects the enabled row the key landed on", async () => {
    const { container, list } = mount(skipOne);
    await flush();

    press(container, "ArrowDown");
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 2).id);
    press(container, "Enter");
    expect(row(container, 2).getAttribute("aria-selected")).toBe("true");
    expect(row(container, 1).getAttribute("aria-selected")).toBeNull();

    list.destroy();
    container.remove();
  });

  it("selects and activates nothing when every item is disabled", async () => {
    const { container, list } = mount(() => true);
    await flush();

    press(container, "ArrowDown");
    press(container, "Home");
    press(container, "End");
    press(container, "PageDown");
    press(container, "Enter");
    click(container, 0);
    expect(active(container)).toBeNull();
    expect(row(container, 0).getAttribute("aria-selected")).toBeNull();

    list.destroy();
    container.remove();
  });

  it("does not call the predicate while scrolling", async () => {
    let calls = 0;
    const { container, list } = mount((item, index) => {
      calls += 1;
      return index === 1;
    });
    await flush();
    const before = calls;

    list.scrollToIndex(15);
    await flush();
    expect(calls).toBe(before);

    press(container, "ArrowDown");
    expect(calls).toBeGreaterThan(before);

    list.destroy();
    container.remove();
  });

  it("does not focus the list when the clicked row is disabled", async () => {
    const { container, list } = mount(skipOne);
    await flush();
    const stop = content(container).hasAttribute("tabindex") ? content(container) : container.querySelector(".vlist");

    click(container, 1);

    expect(document.activeElement === stop).toBe(false);
    expect(active(container)).toBeNull();
    expect(row(container, 1).getAttribute("aria-selected")).toBeNull();
    expect(row(container, 0).getAttribute("aria-selected")).toBeNull();

    list.destroy();
    container.remove();
  });

  it("continues down the same grid column when the cell below is disabled", async () => {
    const container = createContainer({ width: 300, height: 500 });
    const items = createTestItems(12);
    const list = createVList<TestItem>(
      { container, items, item: { height: 40, template: simpleTemplate } },
      [grid({ columns: 3 }), a11y<TestItem>({ isDisabled: (_item, index) => index === 3 })],
    );
    await flush();

    press(container, "Home");
    expect(active(container)).toBe(row(container, 0).id);
    press(container, "ArrowDown");
    expect(active(container)).toBe(row(container, 6).id);
    press(container, "ArrowUp");
    expect(active(container)).toBe(row(container, 0).id);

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
        a11y<TestItem>({ isDisabled: (it) => it.id === 4 }),
        transition<TestItem>({ remove: { duration: 10 } }),
      ],
    ) as ReturnType<typeof createVList<TestItem>> & { removeItem(id: number): boolean };
    await flush();

    content(container).focus();
    press(container, "End");
    expect(active(container)).toBe(row(container, 4).id);

    list.removeItem(5);
    await flush();

    // Row 3 (id 4) is disabled; focus must land on enabled row 2 (id 3), not disabled row 3.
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
        a11y<TestItem>({ isDisabled: (_item, index) => index === 3 || index === 6 }),
      ],
    );
    await flush();

    press(container, "Home");
    expect(active(container)).toBe(row(container, 0).id);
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
        a11y<TestItem>({ isDisabled: (_item, index) => index === 0 || index === 1 || index === 4 || index === 39 || index === 59 }),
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
