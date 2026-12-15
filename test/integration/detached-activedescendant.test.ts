/**
 * vlist — aria-activedescendant must never name an absent row
 *
 * When the focused row scrolls out of the rendered range, `aria-activedescendant`
 * must be removed rather than dangling on a detached element ID. When the focused
 * row re-enters the rendered range, `aria-activedescendant` must be restored.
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
import { syncActiveDescendant } from "../../src/plugins/a11y/focus";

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

describe("aria-activedescendant never names an absent row", () => {
  it("a11y(): clears aria-activedescendant when row 1 scrolls out and restores it on return", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList<TestItem>(
      { container, items: createTestItems(300), item: { height: 40, template: simpleTemplate } },
      [a11y()],
    );
    try {
      await flush();
      const content = getContent(container);

      fireKey(content, "ArrowDown"); // 0
      fireKey(content, "ArrowDown"); // 1
      await flush();

      const activeId = content.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      expect(container.querySelector(`[id="${activeId}"]`)).not.toBeNull();

      // Scroll far away so row 1 is unmounted.
      list.scrollToIndex(180);
      await flush();

      expect(container.querySelector(`[id="${activeId}"]`)).toBeNull();
      expect(content.getAttribute("aria-activedescendant")).toBeNull();

      // Scroll back so row 1 is mounted again.
      list.scrollToIndex(0);
      await flush();

      const restoredId = content.getAttribute("aria-activedescendant");
      expect(restoredId).toBe(activeId);
      expect(container.querySelector(`[id="${restoredId}"]`)).not.toBeNull();
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it("selection(): clears aria-activedescendant when row 1 scrolls out and restores it on return", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList(
      { container, items: createTestItems(300), item: { height: 40, template: simpleTemplate } },
      [selection({ mode: "single" })],
    );
    try {
      await flush();
      const content = getContent(container);

      list.selectNext(); // 0
      list.selectNext(); // 1
      await flush();

      const activeId = content.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      expect(container.querySelector(`[id="${activeId}"]`)).not.toBeNull();

      list.scrollToIndex(180);
      await flush();

      expect(container.querySelector(`[id="${activeId}"]`)).toBeNull();
      expect(content.getAttribute("aria-activedescendant")).toBeNull();

      list.scrollToIndex(0);
      await flush();

      const restoredId = content.getAttribute("aria-activedescendant");
      expect(restoredId).toBe(activeId);
      expect(container.querySelector(`[id="${restoredId}"]`)).not.toBeNull();
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it("grid() + a11y(): clears aria-activedescendant when focused cell scrolls out and restores on return", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList<TestItem>(
      { container, items: createTestItems(300), item: { height: 60, template: simpleTemplate } },
      [grid({ columns: 3 }), a11y()],
    );
    try {
      await flush();
      const content = getContent(container);

      fireKey(content, "Home");
      fireKey(content, "ArrowRight"); // index 1
      await flush();

      const activeId = content.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      expect(container.querySelector(`[id="${activeId}"]`)).not.toBeNull();

      list.scrollToIndex(180);
      await flush();

      expect(container.querySelector(`[id="${activeId}"]`)).toBeNull();
      expect(content.getAttribute("aria-activedescendant")).toBeNull();

      list.scrollToIndex(0);
      await flush();

      const restoredId = content.getAttribute("aria-activedescendant");
      expect(restoredId).toBe(activeId);
      expect(container.querySelector(`[id="${restoredId}"]`)).not.toBeNull();
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it("groups() + a11y(): clears aria-activedescendant when focused row scrolls out and restores on return", async () => {
    const container = createContainer({ width: 300, height: 300 });
    const list = createVList<TestItem>(
      { container, items: createTestItems(300), item: { height: 40, template: simpleTemplate } },
      [
        groups({
          getGroupForIndex: (i) => `G${Math.floor(i / 20)}`,
          headerHeight: 30,
          headerTemplate: (k) => `<div>${k}</div>`,
        }),
        a11y(),
      ],
    );
    try {
      await flush();
      const content = getContent(container);

      fireKey(content, "ArrowDown");
      fireKey(content, "ArrowDown");
      await flush();

      const activeId = content.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      expect(container.querySelector(`[id="${activeId}"]`)).not.toBeNull();

      list.scrollToIndex(180);
      await flush();

      expect(container.querySelector(`[id="${activeId}"]`)).toBeNull();
      expect(content.getAttribute("aria-activedescendant")).toBeNull();

      list.scrollToIndex(0);
      await flush();

      const restoredId = content.getAttribute("aria-activedescendant");
      expect(restoredId).toBe(activeId);
      expect(container.querySelector(`[id="${restoredId}"]`)).not.toBeNull();
    } finally {
      list.destroy();
      container.remove();
    }
  });

  it("syncActiveDescendant clears aria-activedescendant when the connected element at layoutIndex has a different or empty id (group header / post-fold row)", () => {
    const root = document.createElement("div");
    const content = document.createElement("div");
    const headerOrFolded = document.createElement("div");
    content.appendChild(headerOrFolded);
    root.appendChild(content);
    document.body.appendChild(root);
    try {
      const dom = {
        root,
        viewport: root,
        content,
        liveRegion: root,
        renderedElement: () => headerOrFolded,
        enableListbox() {},
      };

      // Case 1: group header at layoutIndex has empty id
      content.setAttribute("aria-activedescendant", "vlist-1-item-2");
      expect(syncActiveDescendant(dom, "vlist-1-item-2", true)).toBe(false);
      expect(content.getAttribute("aria-activedescendant")).toBeNull();

      // Case 2: post-fold row at layoutIndex has a different id
      headerOrFolded.id = "vlist-1-item-12";
      content.setAttribute("aria-activedescendant", "vlist-1-item-2");
      expect(syncActiveDescendant(dom, "vlist-1-item-2", true)).toBe(false);
      expect(content.getAttribute("aria-activedescendant")).toBeNull();
    } finally {
      root.remove();
    }
  });
});
