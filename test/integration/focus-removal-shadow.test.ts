/**
 * Focused-row removal inside an open ShadowRoot.
 *
 * Inside a shadow root `document.activeElement` is the shadow host, never the
 * focused row. Checking `document.activeElement === focused` in `retainFocus`
 * therefore fails on the first unrelated DOM mutation inside `.vlist-content`
 * (disconnecting the observer and clearing `focused`), so when the focused row
 * is later removed, focus is lost to `document.body` instead of recovering onto
 * the list inside the shadow root.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { registerDOM } from "../helpers/dom";
import { capturePrototypeGeometry } from "../helpers/geometry";
import { createVList } from "../../src/core/create";
import { a11y, selection } from "../../src/index";

interface Row {
  id: number;
  value: string;
}

let geometry: ReturnType<typeof capturePrototypeGeometry>;
beforeAll(() => {
  registerDOM();
  geometry = capturePrototypeGeometry();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { get: () => 320, configurable: true });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { get: () => 300, configurable: true });
});
afterAll(() => {
  geometry.restore();
  geometry.assertRestored();
});

const cell = (row: Row): HTMLElement => {
  const span = document.createElement("span");
  span.tabIndex = 0;
  span.textContent = row.value;
  return span;
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

function shadowFixture(owner: "a11y" | "selection") {
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });

  const container = document.createElement("div");
  container.style.width = "300px";
  container.style.height = "320px";
  shadow.append(container);

  const otherInShadow = document.createElement("button");
  otherInShadow.textContent = "Shadow sibling";
  shadow.append(otherInShadow);

  const outsideLight = document.createElement("button");
  outsideLight.textContent = "Light outside";
  document.body.append(outsideLight);

  const list = createVList<Row>(
    {
      container,
      items: Array.from({ length: 5000 }, (_, id) => ({ id, value: `Row ${id}` })),
      item: { height: 48, template: cell },
    },
    [owner === "a11y" ? a11y() : selection()],
  );

  const root = container.querySelector<HTMLElement>(".vlist")!;
  const content = container.querySelector<HTMLElement>(".vlist-content")!;
  const target = content.hasAttribute("tabindex") ? content : root;
  const span = content.querySelector<HTMLElement>("span[tabindex]")!;

  return {
    host,
    shadow,
    list,
    root,
    content,
    target,
    span,
    otherInShadow,
    outsideLight,
    destroy() {
      list.destroy();
      host.remove();
      outsideLight.remove();
    },
  };
}

for (const owner of ["a11y", "selection"] as const) {
  describe(`${owner}: focus removal inside open ShadowRoot`, () => {
    it.serial("recovers focus inside the shadow root after earlier content mutations while focused", async () => {
      const f = shadowFixture(owner);
      try {
        f.span.focus();
        expect(f.shadow.activeElement === f.span).toBe(true);
        expect(document.activeElement === f.host).toBe(true);

        // Scroll slightly so lower rows mount while row 0 (f.span) stays mounted and focused.
        f.list.scrollToIndex(1, "start");
        await settle();
        expect(f.content.contains(f.span)).toBe(true);
        expect(f.shadow.activeElement === f.span).toBe(true);

        // Now scroll far away so the focused row is removed.
        f.list.scrollToIndex(4999, "center");
        await settle();

        expect(f.content.contains(f.span)).toBe(false);
        expect(f.shadow.activeElement === f.target).toBe(true);
        expect(document.activeElement === f.host).toBe(true);
      } finally {
        f.destroy();
      }
    });

    it.serial("recovers focus inside the shadow root on direct focused-row removal", async () => {
      const f = shadowFixture(owner);
      try {
        f.span.focus();
        expect(f.shadow.activeElement === f.span).toBe(true);

        f.list.scrollToIndex(4999, "center");
        await settle();

        expect(f.content.contains(f.span)).toBe(false);
        expect(f.shadow.activeElement === f.target).toBe(true);
        expect(document.activeElement === f.host).toBe(true);
      } finally {
        f.destroy();
      }
    });

    it.serial("does not steal focus moved to a sibling inside the shadow root during removal", async () => {
      const f = shadowFixture(owner);
      try {
        f.span.focus();
        f.list.scrollToIndex(4999, "center");
        f.otherInShadow.focus();
        await settle();

        expect(f.shadow.activeElement === f.otherInShadow).toBe(true);
        expect(document.activeElement === f.host).toBe(true);
      } finally {
        f.destroy();
      }
    });

    it.serial("does not steal focus moved to a light-DOM element outside the shadow root during removal", async () => {
      const f = shadowFixture(owner);
      try {
        f.span.focus();
        f.list.scrollToIndex(4999, "center");
        f.outsideLight.focus();
        await settle();

        expect(document.activeElement === f.outsideLight).toBe(true);
        expect(f.shadow.activeElement).toBeNull();
      } finally {
        f.destroy();
      }
    });
  });
}
