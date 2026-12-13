/** Scroll-driven header follow, decided once.
 *
 * The header is a sibling of the viewport, so an anonymous `scroll()` timeline
 * is the wrong check: it can be true where `timeline-scope` is missing, and
 * the header would then stay put. All three named features are required.
 * happy-dom has no `CSS.supports` and takes the JS path.
 */
let timeline: boolean | null = null;

export function tableScrollTimeline(): boolean {
  if (timeline !== null) return timeline;
  const css = typeof CSS !== "undefined" ? CSS : undefined;
  timeline = !!css && typeof css.supports === "function"
    && css.supports("timeline-scope: --a")
    && css.supports("scroll-timeline: --a inline")
    && css.supports("animation-timeline: --a");
  return timeline;
}

/** Live horizontal range and the classic scrollbar gutter. Layout changes only. */
export function syncTableScrollRange(root: HTMLElement, viewport: HTMLElement): void {
  const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  const gutter = Math.max(0, root.clientWidth - viewport.clientWidth);
  root.style.setProperty("--vlist-table-max-x", `${max}px`);
  root.style.setProperty("--vlist-table-gutter", `${gutter}px`);
}

/** Same read, once more after the current task.
 *
 * The pin toggle runs during table setup, before createVList renders the
 * rows. Overflow is already auto, and the content's min width is already
 * the table width, but with no rows scrollWidth is still clientWidth. The
 * row render is what widens it, later in that same call. The microtask
 * reads after that render. */
export function syncTableScrollRangeSettled(root: HTMLElement, viewport: HTMLElement): void {
  syncTableScrollRange(root, viewport);
  queueMicrotask(() => {
    if (viewport.isConnected) syncTableScrollRange(root, viewport);
  });
}
