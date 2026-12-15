/**
 * vlist — animation clones (transition exit clones & sortable drag ghosts)
 * must be inert, aria-hidden, role-free, and stripped of all IDs (root + descendants).
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../helpers/dom";
import { createContainer } from "../helpers/factory";
import { createVList } from "../../src/core/create";
import { a11y } from "../../src/plugins/a11y";
import { transition } from "../../src/plugins/transition";
import { sortable } from "../../src/plugins/sortable";

interface Row {
  id: number;
  name: string;
}

const origAnimate = HTMLElement.prototype.animate;
let pendingResolvers: Array<() => void> = [];

beforeAll(() => {
  setupDOM();
  HTMLElement.prototype.animate = function () {
    let resolve!: () => void;
    const finished = new Promise<Animation>((r) => {
      resolve = () => r({} as Animation);
    });
    pendingResolvers.push(resolve);
    return { playState: "running", finished, cancel() { resolve(); } } as unknown as Animation;
  };
});

afterAll(() => {
  HTMLElement.prototype.animate = origAnimate;
  teardownDOM();
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function makeRows(n = 5): Row[] {
  return Array.from({ length: n }, (_, id) => ({ id, name: `Row ${id}` }));
}

function assertAllDocIdsUnique(): void {
  const ids = [...document.querySelectorAll<HTMLElement>("[id]")].map((el) => el.id);
  expect(new Set(ids).size).toBe(ids.length);
}

function assertInertClone(clone: HTMLElement): void {
  expect(clone.hasAttribute("id")).toBe(false);
  expect(clone.hasAttribute("role")).toBe(false);
  expect(clone.getAttribute("aria-hidden")).toBe("true");
  expect(clone.hasAttribute("inert")).toBe(true);
  expect(clone.querySelectorAll("[id]").length).toBe(0);
}

describe("animation clones are inert and id-free", () => {
  it("transition() removeItem exit clone is inert, aria-hidden, role-free, and strips descendant ids", async () => {
    pendingResolvers = [];
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) => `<button id="row-btn-${item.id}">Action ${item.id}</button>`,
        },
      },
      [a11y(), transition({ remove: { duration: 200 } })],
    );
    try {
      await flush();
      const content = container.querySelector<HTMLElement>(".vlist-content")!;
      list.removeItem(1);

      // Exit clone is the child without data-index
      const clones = [...content.children].filter((el) => !el.hasAttribute("data-index")) as HTMLElement[];
      expect(clones.length).toBe(1);
      assertInertClone(clones[0]!);
      assertAllDocIdsUnique();
    } finally {
      for (const r of pendingResolvers) r();
      list.destroy();
      container.remove();
    }
  });

  it("transition() removeItems batch exit clones are inert, aria-hidden, role-free, and strip descendant ids", async () => {
    pendingResolvers = [];
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) => `<button id="batch-btn-${item.id}">Action ${item.id}</button>`,
        },
      },
      [a11y(), transition({ remove: { duration: 200 } })],
    );
    try {
      await flush();
      const content = container.querySelector<HTMLElement>(".vlist-content")!;
      list.removeItems([1, 2]);

      const clones = [...content.children].filter((el) => !el.hasAttribute("data-index")) as HTMLElement[];
      expect(clones.length).toBe(2);
      for (const clone of clones) assertInertClone(clone);
      assertAllDocIdsUnique();
    } finally {
      for (const r of pendingResolvers) r();
      list.destroy();
      container.remove();
    }
  });

  it("sortable() drag ghost is inert, aria-hidden, role-free, and does not duplicate row or descendant ids", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) => `<button id="drag-btn-${item.id}">Drag ${item.id}</button>`,
        },
      },
      [a11y(), sortable()],
    );
    try {
      await flush();
      const content = container.querySelector<HTMLElement>(".vlist-content")!;
      const row1 = content.querySelector<HTMLElement>('[data-index="1"]')!;

      row1.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 20,
        clientY: 60,
        pointerId: 1,
        pointerType: "mouse",
      }));
      document.dispatchEvent(new PointerEvent("pointermove", {
        bubbles: true,
        clientX: 20,
        clientY: 85,
        pointerId: 1,
        pointerType: "mouse",
      }));

      const ghost = document.querySelector<HTMLElement>(".vlist-sort-ghost");
      expect(ghost).not.toBeNull();
      assertInertClone(ghost!);
      expect(document.querySelectorAll('[id="drag-btn-1"]').length).toBe(1);
      assertAllDocIdsUnique();

      document.dispatchEvent(new PointerEvent("pointerup", {
        bubbles: true,
        clientX: 20,
        clientY: 85,
        pointerId: 1,
        pointerType: "mouse",
      }));
    } finally {
      list.destroy();
      container.remove();
    }
  });
});
