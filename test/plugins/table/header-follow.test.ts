import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { registerDOM, unregisterDOM } from "../../helpers/dom";
import { createVList } from "../../../src/core/create";
import { page } from "../../../src/plugins/page/plugin";
import { columnPin } from "../../../src/plugins/table/pin";
import { table } from "../../../src/plugins/table/plugin";
import {
  syncTableScrollRange,
  syncTableScrollRangeSettled,
  tableScrollTimeline,
} from "../../../src/plugins/table/timeline";

const cssPath = join(import.meta.dir, "../../..", "src/styles/vlist-table.css");

test("the header follow stylesheet names the timeline, the gutter, and both directions", () => {
  const css = readFileSync(cssPath, "utf8");
  expect(css).toContain(
    "@supports (timeline-scope: --vlist-table-x) and (scroll-timeline-name: --vlist-table-x) and (animation-timeline: --vlist-table-x)",
  );
  expect(css).toContain("scroll-timeline-axis: inline");
  expect(css).toContain("animation-duration: auto");
  expect(css).toContain("animation-duration: 0s !important");
  expect(css).toContain("margin-inline-end: var(--vlist-table-gutter, 0px)");
  expect(css).toContain("@keyframes vlist-table-header-x-rtl");
  expect(css).toContain("translateX(calc(-1 * var(--vlist-table-max-x, 0px)))");
  expect(css).toContain("translateX(calc(-1 * var(--vlist-table-x, 0px)))");
  expect(css).toContain("translateX(calc(var(--vlist-table-x, 0px) - var(--vlist-table-max-x, 0px)))");
  expect(css).toContain("translateX(calc(var(--vlist-table-max-x, 0px) + var(--vlist-table-x, 0px)))");
  expect(css).toContain("animation-direction: reverse");
  expect(css).not.toContain("margin-bottom: calc(-1 * var(--vlist-table-header-height");
});

test("syncTableScrollRange writes the viewport's scroll range and the classic gutter", () => {
  registerDOM();
  try {
    const host = document.createElement("div");
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "scrollWidth", { value: 800 });
    Object.defineProperty(viewport, "clientWidth", { value: 300 });
    Object.defineProperty(host, "clientWidth", { value: 315 });
    syncTableScrollRange(host, viewport);
    expect(host.style.getPropertyValue("--vlist-table-max-x")).toBe("500px");
    expect(host.style.getPropertyValue("--vlist-table-gutter")).toBe("15px");
  } finally {
    unregisterDOM();
  }
});

test("tableScrollTimeline answers once", () => {
  const first = tableScrollTimeline();
  expect(tableScrollTimeline()).toBe(first);
  expect(typeof first).toBe("boolean");
});

test("a settled scroll range is read again after the row render", () => {
  registerDOM();
  const prev = globalThis.queueMicrotask;
  const queued: Array<() => void> = [];
  globalThis.queueMicrotask = (cb: () => void): void => {
    queued.push(cb);
  };
  try {
    const host = document.createElement("div");
    const viewport = document.createElement("div");
    host.appendChild(viewport);
    document.body.appendChild(host);
    let scrollWidth = 300;
    let clientWidth = 300;
    Object.defineProperty(viewport, "scrollWidth", { get: () => scrollWidth });
    Object.defineProperty(viewport, "clientWidth", { get: () => clientWidth });
    Object.defineProperty(host, "clientWidth", { get: () => clientWidth });
    syncTableScrollRangeSettled(host, viewport);
    expect(host.style.getPropertyValue("--vlist-table-max-x")).toBe("0px");
    scrollWidth = 900;
    clientWidth = 400;
    const task = queued[0];
    if (!task) throw new Error("no microtask was scheduled");
    task();
    expect(host.style.getPropertyValue("--vlist-table-max-x")).toBe("500px");
    expect(host.style.getPropertyValue("--vlist-table-gutter")).toBe("0px");
    host.remove();
  } finally {
    globalThis.queueMicrotask = prev;
    unregisterDOM();
  }
});

test("syncTableScrollRange clamps when nothing overflows", () => {
  registerDOM();
  try {
    const host = document.createElement("div");
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "scrollWidth", { value: 100 });
    Object.defineProperty(viewport, "clientWidth", { value: 300 });
    Object.defineProperty(host, "clientWidth", { value: 200 });
    syncTableScrollRange(host, viewport);
    expect(host.style.getPropertyValue("--vlist-table-max-x")).toBe("0px");
    expect(host.style.getPropertyValue("--vlist-table-gutter")).toBe("0px");
  } finally {
    unregisterDOM();
  }
});

test("a row-count change re-reads the scroll range after the rows are rendered", () => {
  registerDOM();
  try {
    interface Row { id: number; name: string; a: string }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const list = createVList<Row>({
      container: host,
      items: [],
      item: { height: 32, template: (row) => row.name },
    }, [
      table({
        rowHeight: 32,
        columns: [
          { key: "name", label: "Name", width: 400 },
          { key: "a", label: "A", width: 400 },
        ],
        features: [columnPin({ pins: { name: "left" } })],
      }),
      page(),
    ]);
    const viewport = host.querySelector(".vlist-viewport") as HTMLElement;
    const root = host.querySelector(".vlist") as HTMLElement;
    let scrollWidth = 400;
    Object.defineProperty(viewport, "scrollWidth", { configurable: true, get: () => scrollWidth });
    Object.defineProperty(viewport, "clientWidth", { configurable: true, get: () => 400 });
    scrollWidth = 900;
    list.setItems([{ id: 1, name: "Name", a: "A" } satisfies Row]);
    expect(root.style.getPropertyValue("--vlist-table-max-x")).toBe("500px");
    list.destroy();
    host.remove();
  } finally {
    unregisterDOM();
  }
});
