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
import { data } from "../../src/plugins/data";
import { groups } from "../../src/plugins/groups";
import type { VListAdapter } from "../../src/types";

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
  // Serial: tests mutate process-global document.activeElement / shadow.activeElement (and HTMLElement.prototype.animate in Bug 2).
  for (const owner of ["a11y", "selection"] as const) {
    it.serial(`Repro A (${owner}): removing the last focused item (index 4 of 5) updates aria-activedescendant to a live row`, async () => {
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

  it.serial("Repro B: focusing a <button> inside row 2 and calling removeItem(2) keeps focus inside the list (not body)", async () => {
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

  it.serial("Shadow root: focusing a <button> inside row 2 in an open ShadowRoot and calling removeItem(2) recovers focus inside the shadow root", async () => {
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

  it.serial("Bug 1a: removing an unrelated earlier row keeps focus on the same item (does not jump to next item)", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      { container, items: makeRows(5), item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [selection({ mode: "single" }), transition({ remove: { duration: 10 } })],
    );
    try {
      const content = getContent(container);
      content.focus();
      fireKey(content, "Home"); // item 0
      fireKey(content, "ArrowDown"); // item 1
      fireKey(content, "ArrowDown"); // item 2
      await settle();

      const beforeId = content.getAttribute("aria-activedescendant");
      expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-id")).toBe("2");

      // Remove unrelated earlier item 0; focus must stay on item 2 (now at index 1), not jump to item 3!
      list.removeItem(0);
      await settle();

      const afterId = content.getAttribute("aria-activedescendant");
      expect(afterId).toBeTruthy();
      const activeRow = container.querySelector(`[id="${afterId}"]`);
      expect(activeRow?.getAttribute("data-id")).toBe("2");
      expect(activeRow?.getAttribute("data-index")).toBe("1");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("Bug 1b: removing the only remaining focused item clears aria-activedescendant on an empty list", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      { container, items: makeRows(1), item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [selection({ mode: "single" }), transition({ remove: { duration: 10 } })],
    );
    try {
      const content = getContent(container);
      content.focus();
      fireKey(content, "Home");
      await settle();
      expect(content.getAttribute("aria-activedescendant")).toBeTruthy();

      list.removeItem(0);
      await settle();

      expect(list.total).toBe(0);
      expect(content.getAttribute("aria-activedescendant")).toBeNull();
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("Bug 2: finalize() does not steal focus if the user moved elsewhere during the removal animation", async () => {
    const origAnimate = HTMLElement.prototype.animate;
    const finishAnims: Array<() => void> = [];
    HTMLElement.prototype.animate = function () {
      let done!: () => void;
      const finished = new Promise<Animation>((r) => {
        done = () => r({} as Animation);
        finishAnims.push(done);
      });
      return { playState: "running", finished, cancel() { done(); } } as unknown as Animation;
    };

    const container = createContainer({ width: 300, height: 300 });
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(outside);

    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: { height: 40, template: (item: Row) => `<button class="del">Delete ${item.id}</button>` },
      },
      [transition({ remove: { duration: 200 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      const btn2 = content.querySelector<HTMLButtonElement>('[data-index="2"] button.del')!;
      btn2.focus();

      list.removeItem(2);
      // User moves focus outside while the 200ms removal animation is still running
      outside.focus();
      expect(document.activeElement === outside).toBe(true);

      // Animation completes and finalize() runs
      for (const done of finishAnims) done();
      await settle();

      expect(document.activeElement === outside).toBe(true);
    } finally {
      HTMLElement.prototype.animate = origAnimate;
      list.destroy();
      container.remove();
      outside.remove();
    }
  });

  it.serial("Bug 3: fromChild skips disabled controls in the replacement row", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: {
          height: 40,
          template: (item: Row) =>
            `<button class="first" ${item.id === 3 ? "disabled" : ""}>First ${item.id}</button>` +
            `<button class="second">Second ${item.id}</button>`,
        },
      },
      [transition({ remove: { duration: 10 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      const btn2 = content.querySelector<HTMLButtonElement>('[data-index="2"] button.first')!;
      btn2.focus();

      // Remove item 2; replacement at index 2 is item 3 whose first button is disabled
      list.removeItem(2);
      await settle();

      const active = document.activeElement as HTMLButtonElement | null;
      expect(active?.disabled).toBe(false);
      expect(active?.className).toBe("second");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("data() adapter: removing the last focused item updates aria-activedescendant to a live loaded row", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const rows = makeRows(5);
    const adapter: VListAdapter<Row> = {
      read: ({ offset, limit }) => Promise.resolve({ items: rows.slice(offset, offset + limit), total: rows.length }),
    };
    const list = createVList(
      { container, item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [a11y(), transition({ remove: { duration: 10 } }), data({ adapter, total: rows.length })],
    );
    try {
      await settle();
      const content = getContent(container);
      content.focus();
      fireKey(content, "End");
      await settle();

      const beforeId = content.getAttribute("aria-activedescendant");
      expect(beforeId).toBeTruthy();
      expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-id")).toBe("4");

      list.removeItem(4);
      await settle();

      const afterId = content.getAttribute("aria-activedescendant");
      expect(afterId).toBeTruthy();
      const activeRow = container.querySelector(`[id="${afterId}"]`);
      expect(activeRow).not.toBeNull();
      expect(activeRow?.getAttribute("data-id")).toBe("3");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("data() adapter with selection(): removing the last focused item points aria-activedescendant at a live row, not the removed id", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const rows = makeRows(5);
    const adapter: VListAdapter<Row> = {
      read: ({ offset, limit }) => Promise.resolve({ items: rows.slice(offset, offset + limit), total: rows.length }),
    };
    const list = createVList(
      { container, item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [selection({ mode: "single" }), transition({ remove: { duration: 10 } }), data({ adapter, total: rows.length })],
    );
    try {
      await settle();
      const content = getContent(container);
      content.focus();
      fireKey(content, "End");
      await settle();

      const beforeId = content.getAttribute("aria-activedescendant");
      expect(beforeId).toBeTruthy();
      expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-id")).toBe("4");

      list.removeItem(4);
      await settle();

      const afterId = content.getAttribute("aria-activedescendant");
      expect(afterId).toBeTruthy();
      const activeRow = container.querySelector(`[id="${afterId}"]`);
      expect(activeRow).not.toBeNull();
      expect(activeRow?.getAttribute("data-id")).toBe("3");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("data() adapter with selection(): removing an unrelated earlier item keeps focus on the same item", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const rows = makeRows(5);
    const adapter: VListAdapter<Row> = {
      read: ({ offset, limit }) => Promise.resolve({ items: rows.slice(offset, offset + limit), total: rows.length }),
    };
    const list = createVList(
      { container, item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [selection({ mode: "single" }), transition({ remove: { duration: 10 } }), data({ adapter, total: rows.length })],
    );
    try {
      await settle();
      const content = getContent(container);
      content.focus();
      fireKey(content, "Home");
      fireKey(content, "ArrowDown");
      fireKey(content, "ArrowDown");
      await settle();
      const beforeId = content.getAttribute("aria-activedescendant");
      expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-id")).toBe("2");

      list.removeItem(0);
      await settle();

      const afterId = content.getAttribute("aria-activedescendant");
      const activeRow = container.querySelector(`[id="${afterId}"]`);
      expect(activeRow?.getAttribute("data-id")).toBe("2");
      expect(activeRow?.getAttribute("data-index")).toBe("1");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("groups(): removing the focused row recovers focus to the replacement row in layout space, not a data-count clamp", async () => {
    const container = createContainer({ width: 300, height: 400 });
    const groupCfg = {
      getGroupForIndex: (i: number) => (i < 3 ? "A" : "B"),
      headerHeight: 30,
      headerTemplate: (key: string) => `<div>${key}</div>`,
    };
    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: { height: 40, template: (item: Row) => `<button class="del">Delete ${item.id}</button>` },
      },
      [groups(groupCfg), transition({ remove: { duration: 10 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      // Layout rows: 0:header A, 1..3: items 0..2, 4:header B, 5: item 3, 6: item 4
      const row4 = content.querySelector<HTMLElement>('[data-id="4"]')!;
      expect(row4.getAttribute("data-index")).toBe("6");
      const btn4 = row4.querySelector<HTMLButtonElement>("button.del")!;
      btn4.focus();
      expect(document.activeElement).toBe(btn4);

      list.removeItem(4);
      await settle();

      // After removal the data count is 4 but the last layout row is index 5
      // (item 3); clamping data-index 6 by the data count lands on row 3 (item 2).
      const active = document.activeElement as HTMLElement | null;
      const row = active?.closest?.("[data-index]");
      expect(row?.getAttribute("data-id")).toBe("3");
      expect(row?.getAttribute("data-index")).toBe("5");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("groups(): removing the last focused item clamps in data space, not by the layout count with headers", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const groupCfg = {
      getGroupForIndex: (i: number) => (i < 3 ? "A" : "B"),
      headerHeight: 30,
      headerTemplate: (key: string) => `<div>${key}</div>`,
    };
    const list = createVList(
      { container, items: makeRows(5), item: { height: 40, template: (item: Row) => `<span>${item.name}</span>` } },
      [groups(groupCfg), selection({ mode: "single" }), transition({ remove: { duration: 10 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      content.focus();
      fireKey(content, "End");
      await settle();

      const beforeId = content.getAttribute("aria-activedescendant");
      expect(beforeId).toBeTruthy();
      expect(container.querySelector(`[id="${beforeId}"]`)?.getAttribute("data-id")).toBe("4");

      list.removeItem(4);
      await settle();

      const afterId = content.getAttribute("aria-activedescendant");
      expect(afterId).toBeTruthy();
      const activeRow = container.querySelector(`[id="${afterId}"]`);
      expect(activeRow).not.toBeNull();
      expect(activeRow?.getAttribute("data-id")).toBe("3");
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it.serial("Shadow root: finalize() does not steal focus back when the user moved to light DOM during the animation", async () => {
    const origAnimate = HTMLElement.prototype.animate;
    const finishAnims: Array<() => void> = [];
    HTMLElement.prototype.animate = function () {
      let done!: () => void;
      const finished = new Promise<Animation>((r) => {
        done = () => r({} as Animation);
        finishAnims.push(done);
      });
      return { playState: "running", finished, cancel() { done(); } } as unknown as Animation;
    };

    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    container.style.width = "300px";
    container.style.height = "300px";
    Object.defineProperty(container, "clientWidth", { value: 300, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 300, configurable: true });
    shadow.append(container);
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(outside);

    const list = createVList(
      {
        container,
        items: makeRows(5),
        item: { height: 40, template: (item: Row) => `<button class="del">Delete ${item.id}</button>` },
      },
      [transition({ remove: { duration: 200 } })],
    );
    try {
      await settle();
      const content = getContent(container);
      const btn2 = content.querySelector<HTMLButtonElement>('[data-index="2"] button.del')!;
      btn2.focus();
      expect(shadow.activeElement).toBe(btn2);

      list.removeItem(2);
      outside.focus();
      expect(document.activeElement).toBe(outside);
      expect(shadow.activeElement).toBeNull();

      for (const done of finishAnims) done();
      await settle();

      expect(document.activeElement).toBe(outside);
      expect(shadow.activeElement).toBeNull();
    } finally {
      HTMLElement.prototype.animate = origAnimate;
      list.destroy();
      host.remove();
      outside.remove();
    }
  });
});
