/**
 * ItemTemplate returning Node (DocumentFragment, Text) — type-level and runtime
 * rendering + recycling without leftover children across core and layout plugins.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../helpers/dom";
import { capturePrototypeGeometry } from "../helpers/geometry";
import { createTestItems, createContainer } from "../helpers/factory";
import type { TestItem } from "../helpers/factory";
import { createVList } from "../../src/core/create";
import type { ItemTemplate } from "../../src/types";
import { grid } from "../../src/plugins/grid";
import { masonry } from "../../src/plugins/masonry";
import { groups } from "../../src/plugins/groups";
import { tree } from "../../src/plugins/tree";

beforeAll(() => setupDOM());
afterAll(() => teardownDOM());

let geometry: ReturnType<typeof capturePrototypeGeometry>;

beforeAll(() => {
  geometry = capturePrototypeGeometry();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    get() { return 200; },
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

const fragmentTemplate: ItemTemplate<TestItem> = (item) => {
  const frag = document.createDocumentFragment();
  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = item.name;
  const badge = document.createElement("em");
  badge.className = "row-badge";
  badge.textContent = `#${item.id}`;
  frag.append(title, badge);
  return frag;
};

const textTemplate: ItemTemplate<TestItem> = (item) =>
  document.createTextNode(`<${item.name}>`);

describe("ItemTemplate returning Node", () => {
  it("renders a DocumentFragment template and re-renders recycled rows without leftovers", async () => {
    const container = createContainer({ width: 300, height: 200 });
    const items = createTestItems(40);
    const list = createVList<TestItem>({
      container,
      items,
      item: { height: 40, template: fragmentTemplate },
    });
    await flush();

    const row0 = container.querySelector<HTMLElement>('[data-index="0"]')!;
    expect(row0).toBeTruthy();
    expect(row0.children.length).toBe(2);
    expect(row0.querySelector(".row-title")?.textContent).toBe("Item 1");
    expect(row0.querySelector(".row-badge")?.textContent).toBe("#1");

    // In-place re-render via updateItem must replace previous fragment children cleanly.
    list.updateItem(1, { name: "Updated 1" });
    await flush();
    const row0Updated = container.querySelector<HTMLElement>('[data-index="0"]')!;
    expect(row0Updated.children.length).toBe(2);
    expect(row0Updated.querySelector(".row-title")?.textContent).toBe("Updated 1");

    // Scroll far down to force element recycling from pool, then check exact child count.
    list.scrollToIndex(30);
    await flush();
    const row30 = container.querySelector<HTMLElement>('[data-index="30"]')!;
    expect(row30).toBeTruthy();
    expect(row30.children.length).toBe(2);
    expect(row30.querySelector(".row-title")?.textContent).toBe("Item 31");
    expect(row30.querySelector(".row-badge")?.textContent).toBe("#31");

    list.destroy();
    container.remove();
  });

  it("renders a Text node template and re-renders recycled rows without leftovers or HTML parsing", async () => {
    const container = createContainer({ width: 300, height: 200 });
    const items = createTestItems(40);
    const list = createVList<TestItem>({
      container,
      items,
      item: { height: 40, template: textTemplate },
    });
    await flush();

    const row0 = container.querySelector<HTMLElement>('[data-index="0"]')!;
    expect(row0).toBeTruthy();
    expect(row0.childNodes.length).toBe(1);
    expect(row0.children.length).toBe(0);
    expect(row0.textContent).toBe("<Item 1>");

    // In-place re-render via updateItem
    list.updateItem(1, { name: "<b>Safe</b>" });
    await flush();
    const row0Updated = container.querySelector<HTMLElement>('[data-index="0"]')!;
    expect(row0Updated.childNodes.length).toBe(1);
    expect(row0Updated.children.length).toBe(0);
    expect(row0Updated.textContent).toBe("<<b>Safe</b>>");

    // Scroll far down to force element recycling from pool
    list.scrollToIndex(30);
    await flush();
    const row30 = container.querySelector<HTMLElement>('[data-index="30"]')!;
    expect(row30).toBeTruthy();
    expect(row30.childNodes.length).toBe(1);
    expect(row30.children.length).toBe(0);
    expect(row30.textContent).toBe("<Item 31>");

    list.destroy();
    container.remove();
  });

  it("supports DocumentFragment and Text templates in grid(), masonry(), groups(), and tree()", async () => {
    // grid()
    {
      const container = createContainer({ width: 300, height: 200 });
      const list = createVList<TestItem>(
        { container, items: createTestItems(12), item: { height: 40, template: fragmentTemplate } },
        [grid({ columns: 3 })],
      );
      await flush();
      const cell = container.querySelector<HTMLElement>('[data-index="0"]')!;
      expect(cell.children.length).toBe(2);
      expect(cell.querySelector(".row-title")?.textContent).toBe("Item 1");
      list.destroy();
      container.remove();
    }

    // masonry()
    {
      const container = createContainer({ width: 300, height: 200 });
      const list = createVList<TestItem>(
        { container, items: createTestItems(12), item: { height: 40, template: textTemplate } },
        [masonry({ columns: 3 })],
      );
      await flush();
      const cell = container.querySelector<HTMLElement>('[data-index="0"]')!;
      expect(cell.childNodes.length).toBe(1);
      expect(cell.textContent).toBe("<Item 1>");
      list.destroy();
      container.remove();
    }

    // groups()
    {
      const container = createContainer({ width: 300, height: 200 });
      const list = createVList<TestItem>(
        { container, items: createTestItems(6), item: { height: 40, template: fragmentTemplate } },
        [groups<TestItem>({
          getGroupForIndex: (i) => (i < 3 ? "A" : "B"),
          header: { height: 30, template: (key) => `Group ${key}` },
        })],
      );
      await flush();
      const itemEl = container.querySelector<HTMLElement>('[data-index="1"]')!;
      expect(itemEl.children.length).toBe(2);
      expect(itemEl.querySelector(".row-title")?.textContent).toBe("Item 1");
      list.destroy();
      container.remove();
    }

    // tree()
    {
      const container = createContainer({ width: 300, height: 200 });
      const list = createVList<TestItem>(
        { container, items: createTestItems(6), item: { height: 40, template: textTemplate } },
        [tree<TestItem>()],
      );
      await flush();
      const row = container.querySelector<HTMLElement>('[data-index="0"]')!;
      expect(row.childNodes.length).toBe(1);
      expect(row.textContent).toBe("<Item 1>");
      list.destroy();
      container.remove();
    }
  });
});
