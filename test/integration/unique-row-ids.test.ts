/**
 * vlist — Unique row IDs per instance
 *
 * Two lists mounted on the same page with the same classPrefix must not emit
 * duplicate row DOM IDs, and each list's `aria-activedescendant` must resolve
 * via `document.getElementById` to a row inside its own container.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../helpers/dom";
import { createTestItems, createContainer, simpleTemplate } from "../helpers/factory";
import type { TestItem } from "../helpers/factory";
import { createVList } from "../../src/core/create";
import { a11y } from "../../src/plugins/a11y";
import { selection } from "../../src/plugins/selection";
import { grid } from "../../src/plugins/grid";
import { groups } from "../../src/plugins/groups";
import { masonry } from "../../src/plugins/masonry";
import { table } from "../../src/plugins/table";
import { tree } from "../../src/plugins/tree";

interface TreeItem {
  id: string;
  name: string;
  children?: TreeItem[];
}

beforeAll(() => setupDOM());
afterAll(() => teardownDOM());

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function getContent(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".vlist-content");
  if (!el) throw new Error("vlist-content not found");
  return el;
}

function fireKey(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

function getRowIds(container: HTMLElement, selector = "[role='option'], [role='row'], [role='treeitem']"): string[] {
  return [...container.querySelectorAll<HTMLElement>(selector)]
    .map((el) => el.id)
    .filter((id) => id.length > 0);
}

function assertUniqueAndResolved(
  containerA: HTMLElement,
  containerB: HTMLElement,
  rowSelector = "[role='option'], [role='row'], [role='treeitem']",
): void {
  const idsA = getRowIds(containerA, rowSelector);
  const idsB = getRowIds(containerB, rowSelector);
  expect(idsA.length).toBeGreaterThan(0);
  expect(idsB.length).toBeGreaterThan(0);

  const combined = [...idsA, ...idsB];
  expect(new Set(combined).size).toBe(combined.length);

  const contentA = getContent(containerA);
  const contentB = getContent(containerB);
  const activeA = contentA.getAttribute("aria-activedescendant");
  const activeB = contentB.getAttribute("aria-activedescendant");

  expect(activeA).toBeTruthy();
  expect(activeB).toBeTruthy();
  expect(activeA).not.toBe(activeB);

  const elA = document.getElementById(activeA!);
  const elB = document.getElementById(activeB!);
  expect(elA).not.toBeNull();
  expect(elB).not.toBeNull();
  expect(containerA.contains(elA)).toBe(true);
  expect(containerB.contains(elA)).toBe(false);
  expect(containerB.contains(elB)).toBe(true);
  expect(containerA.contains(elB)).toBe(false);

  expect(document.querySelectorAll(`[id="${activeA}"]`).length).toBe(1);
  expect(document.querySelectorAll(`[id="${activeB}"]`).length).toBe(1);
}

describe("unique row ids per vlist instance", () => {
  it("a11y(): two lists on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const listA = createVList<TestItem>(
      { container: containerA, items: createTestItems(20), item: { height: 40, template: simpleTemplate } },
      [a11y()],
    );
    const listB = createVList<TestItem>(
      { container: containerB, items: createTestItems(20), item: { height: 40, template: simpleTemplate } },
      [a11y()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB);

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("selection(): two lists on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const listA = createVList(
      { container: containerA, items: createTestItems(20), item: { height: 40, template: simpleTemplate } },
      [selection({ mode: "single" })],
    );
    const listB = createVList(
      { container: containerB, items: createTestItems(20), item: { height: 40, template: simpleTemplate } },
      [selection({ mode: "single" })],
    );
    await flush();

    listA.selectNext();
    listA.selectNext();
    listB.selectNext();
    await flush();

    assertUniqueAndResolved(containerA, containerB);

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("grid(): two grids on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const listA = createVList<TestItem>(
      { container: containerA, items: createTestItems(20), item: { height: 60, template: simpleTemplate } },
      [grid({ columns: 3 }), a11y()],
    );
    const listB = createVList<TestItem>(
      { container: containerB, items: createTestItems(20), item: { height: 60, template: simpleTemplate } },
      [grid({ columns: 3 }), a11y()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB);

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("groups(): two grouped lists on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const groupCfg = {
      getGroupForIndex: (i: number) => (i < 5 ? "A" : "B"),
      headerHeight: 30,
      headerTemplate: (key: string) => `<div>${key}</div>`,
    };
    const listA = createVList<TestItem>(
      { container: containerA, items: createTestItems(12), item: { height: 40, template: simpleTemplate } },
      [groups(groupCfg), a11y()],
    );
    const listB = createVList<TestItem>(
      { container: containerB, items: createTestItems(12), item: { height: 40, template: simpleTemplate } },
      [groups(groupCfg), a11y()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB);

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("masonry(): two masonry lists on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const listA = createVList<TestItem>(
      { container: containerA, items: createTestItems(16), item: { height: 60, template: simpleTemplate } },
      [masonry({ columns: 2 }), a11y()],
    );
    const listB = createVList<TestItem>(
      { container: containerB, items: createTestItems(16), item: { height: 60, template: simpleTemplate } },
      [masonry({ columns: 2 }), a11y()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB);

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("table(): two tables on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 400, height: 300 });
    const containerB = createContainer({ width: 400, height: 300 });
    const cols = [
      { key: "name", label: "Name", width: 200 },
      { key: "id", label: "ID", width: 100 },
    ];
    const listA = createVList<TestItem>(
      { container: containerA, items: createTestItems(15), item: { height: 36, template: simpleTemplate } },
      [table({ columns: cols, rowHeight: 36 }), a11y()],
    );
    const listB = createVList<TestItem>(
      { container: containerB, items: createTestItems(15), item: { height: 36, template: simpleTemplate } },
      [table({ columns: cols, rowHeight: 36 }), a11y()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB, "[role='row'][data-index]");

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });

  it("tree(): two trees on one page have unique row ids and independent aria-activedescendant", async () => {
    const containerA = createContainer({ width: 300, height: 300 });
    const containerB = createContainer({ width: 300, height: 300 });
    const makeNodes = (): TreeItem[] => [
      { id: "n1", name: "Node 1", children: [{ id: "n1-1", name: "Child 1" }] },
      { id: "n2", name: "Node 2" },
    ];
    const tpl = (item: TreeItem) => `<span>${item.name}</span>`;
    const listA = createVList(
      { container: containerA, items: makeNodes(), item: { height: 32, template: tpl } },
      [tree()],
    );
    const listB = createVList(
      { container: containerB, items: makeNodes(), item: { height: 32, template: tpl } },
      [tree()],
    );
    await flush();

    fireKey(getContent(containerA), "ArrowDown");
    fireKey(getContent(containerB), "ArrowDown");
    await flush();

    assertUniqueAndResolved(containerA, containerB, "[role='treeitem']");

    listA.destroy();
    listB.destroy();
    containerA.remove();
    containerB.remove();
  });
});
