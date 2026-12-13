/**
 * vlist — carousel handler
 *
 * The carousel's own engine. Nothing scrolls natively: one position is moved by
 * the hand (a finger, a pen or a mouse), the wheel and the API, and it lands on
 * the stops its owner gives. A drag follows the hand, a release at speed is a
 * throw to a stop ahead, a slow one settles on the nearest, and a strip without
 * stops coasts.
 *
 * It is a logical scroll handler like the runway and the synthetic driver: the
 * position is `state.scrollPosition`, rendered through `state.baseOffset`, and
 * folded back toward the home lap by whole laps.
 *
 * Adapted from material's carousel (github.com/floor/material,
 * src/components/carousel/engine/{input,windowed}.ts and
 * src/core/scroll/input.ts at 69bb729e6), MIT, Copyright (c) 2026 Floor IO.
 */

import type { LogicalScrollConfig, LogicalScrollHandler } from "../../core/logical";
import { applyWrapFold, wrapLaps } from "../../core/fold";
import { SCROLL_IDLE_TIMEOUT, SCROLL_EASING } from "../../constants";
import { createMotion, WHEEL_NOTCH } from "./motion";
import { FLING_SPEED, flingDistance, release } from "./release";

/** Where the strip stops, as positions. A carousel wraps: there is always a next one. */
export interface Stops {
  /** The stop nearest a position. */
  nearest(position: number): number;
  /** The last stop at or before a position. */
  before(position: number): number;
  /** The next stop in a direction. */
  next(stop: number, way: number): number;
  /** As many whole steps ahead as it travels, from the stop behind it, and always at least one. */
  ahead(position: number, way: number, travel: number): number;
}

/** What the handler asks of the carousel, and tells it. */
export interface CarouselEngineOwner {
  readonly stops: Stops;
  /** Whether a movement of the person's lands on a stop. */
  readonly snap: boolean;
  /** Whether one slide shows at a time: a throw then goes one stop. */
  single(): boolean;
  /** A movement is going to this stop. */
  onTarget(stop: number): void;
  /** The hand or the wheel has taken the strip: it is going nowhere of its own. */
  onHold(): void;
  /** A press has become a drag, or the drag is over. */
  onDrag(dragging: boolean): void;
}

export interface CarouselEngine extends LogicalScrollHandler {
  /** Goes to a position on the spring a release settles on; one already running keeps its speed. */
  springTo(position: number): void;
}

/** This long (ms) without a wheel event ends its gesture. */
const WHEEL_QUIET = 120;
/** And this long one of notches, which have no momentum. Fingers are not silent for as long. */
const NOTCH_QUIET = 48;
/** A fresh turn of the wheel lands on a stop it has passed by less than this (px). */
const WHEEL_REACH = 1;
/** How long (s) a wheel's notch takes from where it put the strip to a stop. */
const NOTCH_GLIDE = 0.3;
/** The spring of a wheel across the axis, as in native scrolling (rad/s). */
const WHEEL_RATE = 12;
/** A walk along the stops never goes further than this many. */
const MAX_STEPS = 1024;

/** A control that is typed in, or moved, keeps its own gesture. */
function takes(target: Element): boolean {
  if (target.closest("textarea,select,[contenteditable]:not([contenteditable=false]),video[controls],audio[controls]")) return false;
  const input = target.closest("input");
  return !input || /^(button|submit|reset|checkbox|radio|image)$/.test(input.type);
}

const preventDefault = (event: Event): void => event.preventDefault();

export function createCarouselHandler(config: LogicalScrollConfig, owner: CarouselEngineOwner): CarouselEngine {
  const { state, viewport, content, isX, onFrame, onIdle, mainAxisPadding } = config;
  const { stops } = owner;
  const wrap = config.wrap ?? null;
  const doc = viewport.ownerDocument;
  const win = doc.defaultView!;
  const reduced = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const idleTimeout = config.idleTimeout || SCROLL_IDLE_TIMEOUT;

  let attached = false;
  /** A refresh writes the position without drawing it. */
  let quiet = false;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let previousSize = -1;

  /** The pointer of the press, while it is held. */
  let held: number | null = null;
  let dragging = false;
  /** The press is not a click. */
  let swallow = false;

  let wheelTimer: ReturnType<typeof setTimeout> | null = null;
  let wheelWay = 0;
  let wheelGoesOn = false;
  /** A turn of the wheel across the axis: when, which way, from where, how far, to which stop. */
  let turnTime = -Infinity;
  let turnWay = 0;
  let turnStart = 0;
  let turnDelta = 0;
  let turnTarget = 0;

  // ── Position ────────────────────────────────────────────────────

  /** Writes the motion's position to the engine, folded toward the home lap, and renders it. */
  function draw(): void {
    let position = motion.position();
    let previous = state.scrollPosition;
    const lap = wrap ? wrap.lapSize() : 0;
    if (lap > 0) {
      const laps = wrapLaps((position - wrap!.home()) / lap, wrap!.thresholdLaps);
      if (laps !== 0) {
        const shift = laps * lap;
        // The hand, the throw and the spring go on from the folded coordinates.
        motion.shift(-shift);
        position = motion.position();
        previous -= shift;
        turnStart -= shift;
        turnTarget -= shift;
        applyWrapFold(wrap!, shift, state, content, config.rendered, config.classPrefix ?? "", config.oddClass);
        config.onFold?.(shift);
        wrap!.onFold?.(shift);
      }
    }
    state.prevScrollPosition = previous;
    state.scrollPosition = state.baseOffset = position;
    state.scrollDirection = position > previous ? 1 : position < previous ? -1 : 0;
    if (!quiet) onFrame();
  }

  function idleDue(): void {
    idle = null;
    if (motion.moving() || motion.pressed()) return;
    state.scrollDirection = 0;
    onIdle();
  }
  function scheduleIdle(): void {
    if (!attached) return;
    if (idle !== null) clearTimeout(idle);
    idle = setTimeout(idleDue, idleTimeout);
  }

  const motion = createMotion({
    reducedMotion: (): boolean => reduced?.matches === true,
    connected: (): boolean => viewport.isConnected,
    onFrame: draw,
    onRest: scheduleIdle,
  });

  // ── Landing ─────────────────────────────────────────────────────

  /** Goes to a stop on a spring, and says so once. */
  function travelTo(stop: number, rate?: number): void {
    owner.onTarget(stop);
    motion.moveTo(stop, rate);
  }

  /** Throws the strip to a stop, or to where its speed takes it. */
  function throwTo(landing: number | null, velocity: number): void {
    motion.letGo(release({ position: motion.position(), velocity, landing }), landing);
  }

  /** A step ahead or more, by a distance; one where a single slide shows. */
  function ahead(from: number, way: number, distance: number): number {
    return stops.ahead(from, way, owner.single() ? 0 : distance);
  }

  /** Lets the strip go at a speed (px/s). */
  function letGo(speed: number): void {
    const position = motion.position();
    if (!owner.snap) {
      if (speed) throwTo(null, speed);
      else scheduleIdle();
      return;
    }
    const stop = Math.abs(speed) < FLING_SPEED ? stops.nearest(position) : ahead(position, speed, flingDistance(speed));
    owner.onTarget(stop);
    if (stop !== position) throwTo(stop, speed);
    else scheduleIdle();
  }

  // ── Hand ────────────────────────────────────────────────────────

  const along = (e: PointerEvent): number => isX ? e.clientX : e.clientY;
  const across = (e: PointerEvent): number => isX ? e.clientY : e.clientX;

  /** The press is over, whatever ended it: nothing of it stays. */
  function endPress(): void {
    if (held === null) return;
    const id = held;
    held = null;
    win.removeEventListener("pointermove", onPointerMove, true);
    win.removeEventListener("pointerup", onPointerUp, true);
    win.removeEventListener("pointercancel", onPointerCancel, true);
    viewport.removeEventListener("lostpointercapture", onLostCapture, true);
    win.removeEventListener("blur", onBlur, true);
    doc.removeEventListener("visibilitychange", onHidden, true);
    // Nor in the motion, when nothing that follows moves it.
    if (motion.pressed()) motion.lift(0);
    if (dragging) {
      dragging = false;
      owner.onDrag(false);
    }
    if (viewport.hasPointerCapture?.(id)) viewport.releasePointerCapture(id);
  }

  /** Lets go without a release. */
  function drop(): void {
    if (held === null) return;
    motion.lift(0);
    swallow = false;
    endPress();
    letGo(0);
  }

  /** Lets go at the hand's speed. */
  function lift(time: number): void {
    if (held === null) return;
    const speed = motion.lift(time) ?? 0;
    endPress();
    letGo(speed);
  }

  /** The strip goes where the hand is, once the press is a drag. */
  function follow(e: PointerEvent): void {
    if (held === null) return;
    if (!motion.move(held, along(e), across(e), e.timeStamp)) {
      // It went across: the page's gesture.
      if (!motion.pressed()) drop();
      return;
    }
    if (!dragging) {
      swallow = true;
      dragging = true;
      owner.onDrag(true);
      // From here and not from the press: a click belongs to what is inside.
      try { viewport.setPointerCapture(held); } catch { /* the pointer is gone, the drag goes on without it */ }
    }
    if (e.cancelable) e.preventDefault();
  }

  /**
   * The press has ended and its pointerup is late or unseen. A hand that moves
   * has let go there; one that had stopped, or whose end comes too late to
   * tell, rests where it was.
   */
  function leave(e: Event): void {
    if (held === null) return;
    // A blur has no position, nor has WebKit's lost capture, which is at 0, 0.
    const pointer = e as PointerEvent;
    if ((pointer.clientX || pointer.clientY) && motion.moves(e.timeStamp, along(pointer))) follow(pointer);
    lift(e.timeStamp);
  }

  function onPointerDown(e: PointerEvent): void {
    // Another finger is not a press of this one's.
    if (!e.isPrimary) return;
    swallow = false;
    // Another button, or Control, which on a Mac opens a menu: not a drag.
    if (e.button !== 0 || (e.ctrlKey && e.pointerType === "mouse")) return;
    // Pressed again: its last release was never seen.
    endPress();
    endWheel();
    if (!(e.target instanceof Element) || !takes(e.target)) return;
    // A press that stops a movement is not a choice of what is under it.
    swallow = motion.moving();
    turnTime = -Infinity;
    owner.onHold();
    held = e.pointerId;
    // A finger or a pen across the axis pans the page. A mouse does not: its
    // flicks are the strip's at any angle.
    motion.press(held, along(e), across(e), e.timeStamp, e.pointerType !== "mouse");
    if (idle !== null) { clearTimeout(idle); idle = null; }
    // On the window, for a press is released anywhere, and only while there is one.
    win.addEventListener("pointermove", onPointerMove, true);
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pointercancel", onPointerCancel, true);
    viewport.addEventListener("lostpointercapture", onLostCapture, true);
    win.addEventListener("blur", onBlur, true);
    doc.addEventListener("visibilitychange", onHidden, true);
  }
  function onPointerMove(e: PointerEvent): void {
    if (e.pointerId !== held) return;
    // The button is up: its release went unseen, outside the window or in a menu.
    if ((e.buttons & 1) !== 0) follow(e);
    else leave(e);
  }
  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId === held) lift(e.timeStamp);
  }
  function onPointerCancel(e: PointerEvent): void {
    if (e.pointerId === held) drop();
  }
  function onLostCapture(e: PointerEvent): void {
    // A touch is captured by what it presses until the drag takes it: losing
    // that capture is not losing the viewport's.
    if (e.pointerId === held && e.target === viewport) leave(e);
  }
  function onBlur(e: Event): void {
    if (e.target === win) leave(e);
  }
  function onHidden(e: Event): void {
    if (doc.visibilityState === "hidden") leave(e);
  }
  function onClick(e: MouseEvent): void {
    if (!swallow) return;
    swallow = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  // A key's click is not the press's.
  function onKey(): void {
    swallow = false;
  }

  // ── Wheel ───────────────────────────────────────────────────────

  function endWheel(): void {
    if (wheelTimer !== null) {
      clearTimeout(wheelTimer);
      wheelTimer = null;
    }
  }

  /** A wheel's notches are over: it goes on to a stop, the way it turned. */
  function clicksOn(way: number): void {
    const position = motion.position();
    const lone = motion.lone();
    // One notch alone, from rest on a stop, always goes on to the next.
    const reach = lone !== null && Math.abs(stops.nearest(lone) - lone) < WHEEL_REACH ? WHEEL_NOTCH : WHEEL_REACH;
    let stop = stops.before(position);
    // The last one passed, this way.
    if (way < 0 && stop < position) stop = stops.next(stop, 1);
    for (let i = 0; i < MAX_STEPS && way * (position - stop) >= reach; i++) stop = stops.next(stop, way);
    const gap = stop - position;
    owner.onTarget(stop);
    // From where the notches put it, losing speed all the way.
    if (gap) throwTo(stop, Math.sign(gap) * Math.max(FLING_SPEED, (3 * Math.abs(gap)) / NOTCH_GLIDE));
    else scheduleIdle();
  }

  function wheelDue(): void {
    wheelTimer = null;
    if (motion.pressed() || motion.moving()) return;
    if (wheelGoesOn) clicksOn(wheelWay);
    else letGo(0);
  }

  /** A wheel across the axis: the deltas of a gesture add up, and go to the stop they reach. */
  function turnWheel(e: WheelEvent, delta: number): void {
    e.preventDefault();
    endPress();
    endWheel();
    const position = motion.position();
    const way = Math.sign(delta);
    const fresh = e.timeStamp - turnTime >= WHEEL_QUIET || way !== turnWay;
    if (way !== turnWay) motion.cancel();
    if (fresh) {
      turnWay = way;
      turnStart = turnTarget = position;
      turnDelta = 0;
    }
    turnTime = e.timeStamp;
    turnDelta += delta * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? state.containerSize : 1);
    const destination = turnStart + turnDelta;
    const reach = fresh ? WHEEL_REACH : 0;
    let stop = stops.before(turnStart);
    for (let i = 0; i < MAX_STEPS && (way * (stop - destination) < -reach || way * (stop - turnStart) <= 0); i++) {
      stop = stops.next(stop, way);
    }
    if (way * (stop - turnTarget) > 0) {
      turnTarget = stop;
      travelTo(stop, WHEEL_RATE);
    }
  }

  function onWheel(e: WheelEvent): void {
    // With Ctrl it zooms the page.
    if (e.ctrlKey || e.defaultPrevented || motion.pressed()) return;
    if (e.target instanceof Element && !takes(e.target)) return;
    let delta = isX ? e.deltaX : e.deltaY;
    const cross = isX ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < Math.abs(cross)) {
      // A vertical wheel turns a horizontal carousel. A horizontal one over a
      // vertical carousel is the page's.
      if (!isX) return;
      if (owner.snap) {
        turnWheel(e, cross);
        return;
      }
      delta = cross;
    }
    if (!delta) return;
    e.preventDefault();
    endWheel();
    turnTime = -Infinity;
    owner.onHold();
    const travel = motion.wheel(delta, e.deltaMode, e.timeStamp);
    if (travel !== null) {
      // Lines and pages: a strip about to rest on a stop is on it, or a click
      // would go to where it already goes.
      if (owner.snap) travelTo(ahead(motion.position() + Math.sign(travel) * WHEEL_REACH, travel, Math.abs(travel)));
      else motion.moveTo(motion.destination() + travel);
      return;
    }
    wheelWay = Math.sign(delta);
    wheelGoesOn = motion.notched() && owner.snap;
    // With nothing to land on it has come to rest all the same.
    wheelTimer = setTimeout(wheelDue, wheelGoesOn ? NOTCH_QUIET : WHEEL_QUIET);
  }

  // ── Handler ─────────────────────────────────────────────────────

  /** Something else moves the position: a press and a wheel's gesture are over. */
  function endInput(): void {
    endWheel();
    endPress();
    turnTime = -Infinity;
  }

  return {
    setLogical(position: number): void {
      endInput();
      motion.jump(position);
    },
    getLogical: (): number => state.scrollPosition,
    getMaxLogical: (): number => Math.max(0, state.totalSize + mainAxisPadding - state.containerSize),

    refresh(totalSize: number): void {
      const changed = totalSize !== state.totalSize || previousSize !== state.containerSize;
      previousSize = state.containerSize;
      state.totalSize = totalSize;
      if (!changed) return;
      // The lap may have changed under the position: fold it, and let the caller render.
      quiet = true;
      draw();
      quiet = false;
    },

    shiftBy(delta: number): void {
      motion.shift(delta);
      draw();
      if (!motion.moving()) scheduleIdle();
    },

    cancelScroll(): void {
      endInput();
      motion.cancel();
      scheduleIdle();
    },

    smoothScrollTo(
      target: number | (() => number),
      duration: number,
      _setFn?: (position: number) => void,
      easing: (t: number) => number = SCROLL_EASING,
      onComplete?: () => void,
    ): void {
      endInput();
      motion.glide(typeof target === "function" ? target : (): number => target, duration, easing, onComplete);
    },

    springTo(position: number): void {
      endInput();
      motion.moveTo(position);
    },

    attach(): void {
      if (attached) return;
      attached = true;
      // Nothing scrolls natively along the axis: the position is the motion's.
      viewport.style[isX ? "overflowX" : "overflowY"] = "hidden";
      // A finger across the axis pans the page; along it, it is the strip's.
      viewport.style.touchAction = `pinch-zoom pan-${isX ? "y" : "x"}`;
      viewport.style.overflowAnchor = "none";
      // A drag with a mouse selects no text on its way.
      viewport.style.userSelect = "none";
      viewport.style.setProperty("-webkit-user-select", "none");
      content.style[isX ? "width" : "height"] = "100%";
      // Clipped, not hidden: the browser has nothing to scroll when a slide takes focus.
      content.style.overflow = "clip";
      content.style.overflowAnchor = "none";
      viewport[isX ? "scrollLeft" : "scrollTop"] = 0;
      viewport.addEventListener("pointerdown", onPointerDown);
      viewport.addEventListener("click", onClick, true);
      // What is inside is not dragged out, as with native scrolling.
      viewport.addEventListener("dragstart", preventDefault);
      if (config.wheelEnabled) viewport.addEventListener("wheel", onWheel, { passive: false });
      win.addEventListener("keydown", onKey, true);
    },

    detach(): void {
      if (!attached) return;
      endInput();
      motion.cancel();
      attached = false;
      if (idle !== null) {
        clearTimeout(idle);
        idle = null;
      }
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("click", onClick, true);
      viewport.removeEventListener("dragstart", preventDefault);
      viewport.removeEventListener("wheel", onWheel);
      win.removeEventListener("keydown", onKey, true);
      viewport.style.overflowX = viewport.style.overflowY = viewport.style.touchAction = viewport.style.overflowAnchor = "";
      viewport.style.userSelect = "";
      viewport.style.removeProperty("-webkit-user-select");
      content.style.overflow = content.style.overflowAnchor = "";
    },
  };
}
