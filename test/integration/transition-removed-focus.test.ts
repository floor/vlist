/**
 * vlist — transition() focus survives removing the focused item
 *
 * Repro A: 5 items with [selection(), transition()] or [a11y(), transition()];
 * focus index 4 (aria-activedescendant on the last row), then removeItem(4).
 * Focus must clamp to index 3 and aria-activedescendant must name a live row.
 *
 * Repro B: focus a <button> inside row 2, then removeItem(2). Focus must not
 * drop to document.body (closest("[data-index]") finds the row).
 *
 * Shadow root: same Repro B inside an open ShadowRoot using root.activeElement.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { setupDOM, teardownDOM } from "../helpers/dom";
import { createContainer, simpleTemplate } from "../helpers/factory";
import { createVList } from "../../src/core/create";
import { a11y } from "../../src/plugins/a11y";
import { selection } from "../../src/plugins/selection";
import { transition } from "../../src/plugins/transition";

interface Row {
  id: number;
  name: string;
}

beforeAll(() => {
  setupDOM();
  // happy-dom Element.prototype.animate stub that finishes synchronously on next microtask
  if (typeof HTMLElement.prototype.animate !== "function") {
    HTMLElement.prototype.animate = function () {
      const finished = Promise.resolve({} as Animation);
      return { playState: "finished", finished, cancel() {} } as unknown as Animation;
    };
  }
});
afterAll(() => teardownDOM());

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

function makeRows(n = 5): Row[] {
  return Array.from({ length: n }, (_, id) => ({ id, name: `Item ${id}` }));
}

function getContent(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".vlist-content");
  if (!el) throw new Error("vlist-content not found");
  return el;
}

function fireKey(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

describe("transition() — focus survives removing the focused item", () => {
  for (const owner of ["a11y", "selection"] as const) {
    it(`Repro A (${owner}): removing the last focused item (index 4 of 5) updates aria-activedescendant to a live row`, async () => {
      const container = createContainer({ width: 300, height: 300 });
      const list = createVList(
        { container, items: makeRows(5), item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
        [owner === "a11y" ? a11y() : selection({ mode: "single" }), transition({ remove: { duration: 10 } })],
      );
      try {
        const content = getContent(container);
        content.focus();
        fireKey(content, "End");
        await settle();

        const beforeId = content.getAttribute("aria-activedescendant");
        expect(beforeId).toBeTruthy();
        expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-index")).toBe("4");

        list.removeItem(4);
        await settle();

        expect(list.total).toBe(4);
        const afterId = content.getAttribute("aria-activedescendant");
        expect(afterId).toBeTruthy();
        const activeRow = container.querySelector(`[id="${afterId}"]`);
        expect(activeRow).not.toBeNull();
        expect(activeRow?.getAttribute("data-index")).toBe("3");
      } finally {
        list.destroy();
        container.remove();
      }
    });
  }

  it("Repro B: focusing a <button> inside row 2 and calling removeItem(2) keeps focus inside the list (not body)", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) => `<button class="del">Delete ${item.id}</button>`,
        },
      },
      [transition({ remove: { duration: 10 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      const row2 = content.querySelector<HTMLElement>('[data-index="2"]')!;
      const btn2 = row2.querySelector<HTMLButtonElement>("button.del")!;
      btn2.focus();
      expect(document.activeElement).toBe(btn2);

      list.removeItem(2);
      await settle();

      expect(document.activeElement !== document.body).toBe(true);
      expect(container.contains(document.activeElement)).toBe(true);
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it("Shadow root: focusing a <button> inside row 2 in an open ShadowRoot and calling removeItem(2) recovers focus inside the shadow root", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    container.style.width = "300px";
    container.style.height = "300px";
    Object.defineProperty(container, "clientWidth", { value: 300, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 300, configurable: true });
    shadow.append(container);

    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) => `<button class="del">Delete ${item.id}</button>`,
        },
      },
      [transition({ remove: { duration: 10 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      const row2 = content.querySelector<HTMLElement>('[data-index="2"]')!;
      const btn2 = row2.querySelector<HTMLButtonElement>("button.del")!;
      btn2.focus();
      expect(shadow.activeElement).toBe(btn2);
      expect(document.activeElement).toBe(host);

      list.removeItem(2);
      await settle();

      expect(shadow.activeElement).not.toBeNull();
      expect(container.contains(shadow.activeElement)).toBe(true);
      expect(document.activeElement).toBe(host);
    } finally {
      list.destroy();
      host.remove();
    }
  });
});
