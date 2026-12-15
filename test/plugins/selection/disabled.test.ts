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
import { selection } from "../../../src/plugins/selection";

beforeAll(() => setupDOM());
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

    list.select(1);
    expect(calls).toBeGreaterThan(before);

    list.destroy();
    container.remove();
  });
});
