/** Dragging the thumb past the end of an autosized list (#106).
 *
 * The last rows are taller than the estimate. A drag that reaches the end
 * and keeps going measures them, and the list grows under the pointer.
 * The drag has to grab the thumb: scroll moves with the pointer, and it
 * does not move on the press alone. After that, once the growth settles,
 * a native list stays at `scrollTop === scrollHeight - clientHeight` and
 * a synthetic thumb sits on the end of the track. That holds when the
 * pointer is released right after the last move past the end, before the
 * growth settles. A drag that goes back into the track before release
 * stays where it was released, when the growth lands later.
 *
 * A measurement that merely leaves the list on the height published so far
 * is not that drag. Appending items, scrollToIndex, and restoring a
 * snapshot must stay where that call put them, in a vertical list, a
 * horizontal list, a synthetic list, and a page list.
 *
 * The native launch leaves Chromium's scrollbars visible and turns overlay
 * scrollbars off, so the drag hits the browser's own thumb. Build first.
 * Uses scripts/browser-driver.mjs. `test:browser` runs this script.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { findChrome } from "./browser-driver.mjs";
import { pinPage } from "./browser-page.mjs";

const root = resolve(import.meta.dir, "..");
const html = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/vlist.css">
<style>
  body { margin: 16px; }
  #list { width: 420px; height: 240px; }
</style>
<div id="list"></div>
<script type="module">
import { createVList, autosize, scrollbar, snapshots, page } from "/index.js";
const q = new URLSearchParams(location.search);
const kind = q.get("kind") || "native";
const horizontal = q.get("axis") === "x";
const jump = q.get("fixture") === "jump";
const items = jump
  ? Array.from({ length: 100 }, (_, i) => ({ id: i, h: i === 17 ? 4000 : 40 }))
  : Array.from({ length: 80 }, (_, i) => ({ id: i, h: i >= 65 ? 110 : (i % 4 === 0 ? 72 : 36) }));
const plugins = [autosize()];
if (kind === "synthetic" || kind === "auto") plugins.push(scrollbar({ autoHide: false }));
if (kind === "page") plugins.unshift(page());
if (jump) plugins.push(snapshots());
const mode = kind === "synthetic" ? "synthetic" : (kind === "auto" ? "auto" : "native");
window.list = createVList({
  container: "#list",
  items,
  orientation: horizontal ? "horizontal" : "vertical",
  item: horizontal
    ? { estimatedWidth: jump ? 40 : 36, template: (row) => '<div style="width:' + row.h + 'px;height:100%;box-sizing:border-box">row ' + row.id + '</div>' }
    : { estimatedHeight: jump ? 40 : 36, template: (row) => '<div style="height:' + row.h + 'px;box-sizing:border-box">row ' + row.id + '</div>' },
  scroll: { mode, idleTimeout: 150 },
}, plugins);
window.sample = () => {
  const host = document.querySelector(".vlist");
  const vp = host.querySelector(".vlist-viewport");
  const content = host.querySelector(".vlist-content");
  const pageList = host.classList.contains("vlist--page");
  const x = host.classList.contains("vlist--horizontal");
  const track = host.querySelector(x ? ".vlist-scrollbar--horizontal" : ".vlist-scrollbar:not(.vlist-scrollbar--horizontal)");
  const thumb = track ? track.querySelector(".vlist-scrollbar__thumb") : null;
  const vpBox = vp.getBoundingClientRect();
  const trackBox = track ? track.getBoundingClientRect() : null;
  const thumbBox = thumb ? thumb.getBoundingClientRect() : null;
  const nativeMax = Math.max(0, x ? vp.scrollWidth - vp.clientWidth : vp.scrollHeight - vp.clientHeight);
  const raw = content.style[x ? "width" : "height"];
  const view = pageList
    ? (x ? window.innerWidth : window.innerHeight)
    : (x ? vp.clientWidth : vp.clientHeight);
  const max = raw.endsWith("px")
    ? Math.max(0, parseFloat(raw) - view)
    : (track ? Number(track.getAttribute("aria-valuemax")) : nativeMax);
  return {
    pos: window.list.getScrollPosition(),
    scrollTop: x ? vp.scrollLeft : vp.scrollTop,
    max,
    nativeMax,
    content: raw,
    valueMax: track ? Number(track.getAttribute("aria-valuemax")) : max,
    valueNow: track ? Number(track.getAttribute("aria-valuenow")) : (x ? vp.scrollLeft : vp.scrollTop),
    gutter: x ? vp.offsetHeight - vp.clientHeight : vp.offsetWidth - vp.clientWidth,
    vpStart: x ? vpBox.left : vpBox.top,
    vpEnd: x ? vpBox.right : vpBox.bottom,
    cross: x ? vpBox.bottom : vpBox.right,
    thumbStart: thumbBox && trackBox ? (x ? thumbBox.left - trackBox.left : thumbBox.top - trackBox.top) : null,
    thumbSize: thumbBox ? (x ? thumbBox.width : thumbBox.height) : null,
    trackSize: trackBox ? (x ? trackBox.width : trackBox.height) : null,
    gap: thumbBox && trackBox ? (x ? trackBox.right - thumbBox.right : trackBox.bottom - thumbBox.bottom) : null,
    trackCross: trackBox ? (x ? trackBox.top : trackBox.left) : null,
    trackThickness: trackBox ? (x ? trackBox.height : trackBox.width) : null,
    thumbCenter: thumbBox ? (x ? thumbBox.left + thumbBox.width / 2 : thumbBox.top + thumbBox.height / 2) : null,
  };
};
window.runIndex = () => { window.list.scrollToIndex(18); return window.sample(); };
window.runAppend = () => {
  window.list.scrollToIndex(18);
  window.list.appendItems([{ id: 500, h: 300 }, { id: 501, h: 300 }]);
  return window.sample();
};
window.runRestore = async () => {
  window.list.scrollToIndex(20);
  const snap = window.list.getScrollSnapshot();
  window.list.scrollToIndex(0);
  await window.list.restoreScroll(snap, false);
  return window.sample();
};
window.ready = true;
</script>`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    if (["/index.js", "/synthetic-driver.js", "/vlist.css"].includes(path)) {
      return new Response(Bun.file(`${root}/dist${path}`));
    }
    return new Response("Not found", { status: 404 });
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  headless: true,
  executablePath: findChrome(),
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-features=OverlayScrollbar"],
});
const child = browser.process();
for (const stream of [child?.stdin, child?.stdout, child?.stderr]) stream?.unref?.();

let checks = 0;
let failures = 0;
const check = (ok, label, detail) => {
  checks++;
  if (ok) console.log(`PASS ${label}`);
  else { failures++; console.error(`FAIL ${label}: ${detail}`); }
};

async function open(page, query, viewport) {
  await pinPage(page, viewport);
  await page.goto(`${server.url}?${query}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await sleep(200);
}

function along(sample, delta) {
  const x = sample.gutter > 0 ? sample.cross - sample.gutter / 2 : sample.cross - 4;
  return { cross: x, along: sample.vpStart + delta };
}

// A point on the scrollbar: `along` the scroll axis, `cross` the other one.
const press = (page, horizontal, point) =>
  horizontal ? page.mouse.move(point.along, point.cross) : page.mouse.move(point.cross, point.along);

async function settleAfterRelease(page) {
  let signature = "";
  let stable = 0;
  for (let i = 0; i < 24 && stable < 3; i++) {
    const next = await page.evaluate(() => {
      const sample = window.sample();
      return `${sample.content}|${sample.valueMax}|${sample.pos}|${sample.gap}`;
    });
    stable = next === signature ? stable + 1 : 0;
    signature = next;
    await sleep(80);
  }
}

async function holdStill(page) {
  let signature = "";
  let stable = 0;
  for (let i = 0; i < 12 && stable < 2; i++) {
    const next = await page.evaluate(() => window.sample().pos);
    stable = next === signature ? stable + 1 : 0;
    signature = next;
    await sleep(80);
  }
}

/**
 * Grab the thumb and drag it past the end of the track.
 * - "pause": hold still at the end until scroll settles, then release.
 * - "immediate": release right after the last move past the end.
 * - "reverse": hold still at the end, move back into the track, and release
 *   35 ms later, inside the 150 ms idle interval.
 */
async function dragPastEnd(page, kind, gesture = "pause", axis = "y") {
  const horizontal = axis === "x";
  await open(page, `kind=${kind}&axis=${axis}&fixture=drag`);
  const start = await page.evaluate(() => window.sample());
  let origin = kind === "synthetic"
    ? { cross: start.trackCross + start.trackThickness / 2, along: start.thumbCenter }
    : along(start, 12);
  let grabbed = null;
  const candidates = kind === "synthetic"
    ? [origin]
    : [4, 8, 12, 16, 20, 24, 28, 32, 40, (start.gutter || 8) + 10].map((dy) => along(start, dy));
  for (const point of candidates) {
    if (kind !== "synthetic") {
      await page.evaluate(() => window.list.scrollToIndex(0));
      await sleep(60);
    }
    const before = await page.evaluate(() => window.sample().pos);
    await press(page, horizontal, point);
    await page.mouse.down();
    await sleep(30);
    const afterDown = await page.evaluate(() => window.sample().pos);
    const step = kind === "synthetic" ? 36 : 30;
    await press(page, horizontal, { cross: point.cross, along: point.along + step });
    await sleep(40);
    const afterMove = await page.evaluate(() => window.sample().pos);
    const pressed = afterDown - before;
    const dragged = afterMove - afterDown;
    if (pressed < 20 && dragged > 40) {
      grabbed = { before, afterDown, afterMove, point };
      origin = point;
      break;
    }
    await page.mouse.up();
  }
  if (!grabbed) {
    return { start, released: null, end: await page.evaluate(() => window.sample()), grabbed: null };
  }
  const endAlong = start.vpEnd + 48;
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const y = origin.along + (endAlong - origin.along) * (i / steps);
    await press(page, horizontal, { cross: origin.cross, along: y });
    await sleep(40);
  }
  // The native drag keeps its own offset until the button comes up. Hold
  // still so the anchor can arm, then release, then let that snap settle.
  if (gesture !== "immediate") await holdStill(page);
  if (gesture === "reverse") {
    const back = start.vpStart + (start.vpEnd - start.vpStart) * 0.3;
    await press(page, horizontal, { cross: origin.cross, along: back });
    await sleep(35);
  }
  const released = await page.evaluate(() => window.sample());
  await page.mouse.up();
  await settleAfterRelease(page);
  return { start, released, end: await page.evaluate(() => window.sample()), grabbed };
}

/** The drag ended at the end of the track: the list is at its grown end. */
function checkAtEnd(kind, label, end, detail) {
  if (kind === "synthetic") {
    check(end.gap != null && end.gap <= 4, `${label}: the thumb reaches the track end when the pointer goes past it`, detail);
    return;
  }
  check(
    end.nativeMax > 0 && Math.abs(end.scrollTop - end.nativeMax) <= 1,
    `${label}: after the drag, the scroll offset stays at the grown end`,
    detail,
  );
}

const layouts = [
  { name: "vertical", kind: "native", axis: "y" },
  { name: "horizontal", kind: "native", axis: "x" },
  { name: "synthetic", kind: "synthetic", axis: "y" },
  { name: "page", kind: "page", axis: "y" },
];

try {
  console.log(await browser.version());
  const drags = [
    { kind: "native", axis: "y", gesture: "pause" },
    { kind: "synthetic", axis: "y", gesture: "pause" },
    { kind: "native", axis: "y", gesture: "immediate" },
    { kind: "synthetic", axis: "y", gesture: "immediate" },
    { kind: "native", axis: "x", gesture: "immediate" },
    { kind: "native", axis: "y", gesture: "reverse" },
    { kind: "synthetic", axis: "y", gesture: "reverse" },
    { kind: "native", axis: "x", gesture: "reverse" },
  ];
  for (const { kind, axis, gesture } of drags) {
    const label = `${kind}${axis === "x" ? " horizontal" : ""} ${gesture}`;
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.stack ?? String(e)));
    try {
      const { start, released, end, grabbed } = await dragPastEnd(page, kind, gesture, axis);
      const detail = `grabbed=${JSON.stringify(grabbed)} start=${JSON.stringify(start)} released=${JSON.stringify(released)} end=${JSON.stringify(end)}`;
      check(errors.length === 0, `${label}: no pageerror`, errors.join("\n"));
      check(!!grabbed, `${label}: the thumb was grabbed and scroll moved with the pointer`, detail);
      if (gesture === "reverse") {
        // Moved back into the track before release: the list stays there,
        // well short of the end, after any later growth.
        check(
          released != null && released.max - released.pos > 200 && end.max - end.pos > 200,
          `${label}: a drag that leaves the end before release does not snap back to it`,
          detail,
        );
        continue;
      }
      const grew = kind === "native"
        ? parseFloat(end.content) > parseFloat(start.content) + 8
        : end.valueMax > start.valueMax + 8;
      check(grew, `${label}: measuring the last rows grows the list`, detail);
      checkAtEnd(kind, label, end, detail);
    } catch (error) {
      failures++;
      checks++;
      console.error(`FAIL ${label} drag: ${error.stack ?? error}`);
    } finally {
      await page.close();
    }
  }

  for (const layout of layouts) {
    for (const op of ["runIndex", "runAppend", "runRestore"]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.stack ?? String(e)));
      try {
        const viewport = layout.kind === "page" ? { height: 420 } : undefined;
        await open(page, `kind=${layout.kind}&axis=${layout.axis}&fixture=jump`, viewport);
        const before = await page.evaluate((name) => window[name](), op);
        await sleep(500);
        const after = await page.evaluate(() => window.sample());
        const detail = `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`;
        check(errors.length === 0, `${layout.name} ${op}: no pageerror`, errors.join("\n"));
        check(
          after.max > after.pos + 8,
          `${layout.name} ${op}: the list does not jump to the new end`,
          detail,
        );
      } catch (error) {
        failures++;
        checks++;
        console.error(`FAIL ${layout.name} ${op}: ${error.stack ?? error}`);
      } finally {
        await page.close();
      }
    }
  }

  // #596: while the button is held past the end, custom thumb stays at the
  // track end on every frame (Auto & Synthetic), and native scrollTop does not
  // oscillate or move back under small pointer movement while held.
  for (const kind of ["auto", "synthetic", "native"]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.stack ?? String(e)));
    try {
      await open(page, `kind=${kind}&axis=y&fixture=drag`);
      const start = await page.evaluate(() => window.sample());
      const custom = kind !== "native";
      let origin = custom
        ? { cross: start.trackCross + start.trackThickness / 2, along: start.thumbCenter }
        : null;
      if (!custom) {
        for (const dy of [8, 12, 16, 20, 28, 36]) {
          await page.evaluate(() => window.list.scrollToIndex(0));
          await sleep(50);
          const pt = along(start, dy);
          const before = await page.evaluate(() => window.sample().pos);
          await press(page, false, pt);
          await page.mouse.down();
          await sleep(30);
          const ad = await page.evaluate(() => window.sample().pos);
          await press(page, false, { cross: pt.cross, along: pt.along + 30 });
          await sleep(40);
          const am = await page.evaluate(() => window.sample().pos);
          await page.mouse.up();
          if (ad - before < 20 && am - ad > 40) { origin = pt; break; }
        }
        await page.evaluate(() => window.list.scrollToIndex(0));
        await sleep(80);
      }
      check(!!origin, `${kind} #596 hold: grabbed thumb`, JSON.stringify(start));
      if (!origin) continue;

      await press(page, false, origin);
      await page.mouse.down();
      await sleep(20);
      const endAlong = start.vpEnd + 48;
      const steps = kind === "synthetic" ? 5 : 15;
      for (let i = 1; i <= steps; i++) {
        await press(page, false, { cross: origin.cross, along: origin.along + (endAlong - origin.along) * (i / steps) });
        await sleep(kind === "synthetic" ? 10 : 25);
      }

      // Record every rAF frame while holding the button down past the end
      await page.evaluate(() => {
        window._holdFrames = [];
        window._recording = true;
        const tick = () => {
          if (!window._recording) return;
          window._holdFrames.push(window.sample());
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      if (custom) {
        await sleep(600);
      } else {
        for (let i = 0; i < 10; i++) {
          await sleep(60);
          await press(page, false, { cross: origin.cross, along: endAlong + (i % 2 === 0 ? 2 : -2) });
        }
      }
      const holdFrames = await page.evaluate(() => { window._recording = false; return window._holdFrames; });
      const beforeUp = await page.evaluate(() => window.sample());
      await page.mouse.up();
      await settleAfterRelease(page);
      const end = await page.evaluate(() => window.sample());

      check(errors.length === 0, `${kind} #596 hold: no pageerror`, errors.join("\n"));
      if (custom) {
        const maxGap = Math.max(...holdFrames.map((f) => f.gap ?? 999));
        check(
          maxGap <= 1,
          `${kind} #596 hold: custom thumb stays at track end (gap <= 1px) on every held frame`,
          `maxGap=${maxGap} first=${JSON.stringify(holdFrames[0])} last=${JSON.stringify(holdFrames.at(-1))}`,
        );
        check(
          end.gap != null && end.gap <= 1 && Math.abs(end.pos - beforeUp.pos) <= 1,
          `${kind} #596 hold: after release, list stays at end with no jump`,
          `beforeUp=${JSON.stringify(beforeUp)} end=${JSON.stringify(end)}`,
        );
      } else {
        let reversals = 0;
        let maxDrop = 0;
        let prev = holdFrames[0]?.scrollTop ?? 0;
        for (const f of holdFrames) {
          if (f.scrollTop < prev - 2) {
            reversals++;
            maxDrop = Math.max(maxDrop, prev - f.scrollTop);
          }
          prev = f.scrollTop;
        }
        check(
          reversals === 0,
          `${kind} #596 hold: native thumb does not move back while held past end`,
          `reversals=${reversals} maxDrop=${maxDrop} sample=${JSON.stringify(holdFrames.slice(0, 6))}`,
        );
        check(
          end.nativeMax > 0 && Math.abs(end.scrollTop - end.nativeMax) <= 1,
          `${kind} #596 hold: after release, native scrollTop settles at grown end`,
          `beforeUp=${JSON.stringify(beforeUp)} end=${JSON.stringify(end)}`,
        );
      }
    } catch (error) {
      failures++;
      checks++;
      console.error(`FAIL ${kind} #596 hold: ${error.stack ?? error}`);
    } finally {
      await page.close();
    }
  }

  console.log(`SUMMARY checks=${checks} failures=${failures}`);
  assert.equal(failures, 0, `${failures} autosize thumb-drag checks failed`);
  console.log("PASS autosize thumb drag stays at the grown end");
} finally {
  await browser.close();
  server.stop();
}
