/**
 * vlist — carousel handler
 *
 * The carousel's own engine. Nothing scrolls natively: one position is moved by
 * the hand (a finger, a pen or a mouse), the wheel and the API, and it lands on
 * the stops its owner gives. A drag follows the hand, a release at speed is a
 * throw to a stop ahead, a slow one settles on the nearest, and a strip without
 * stops coasts.
 *
 * It is a logical scroll handler like the synthetic driver: the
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
import { createMotion, SLOP } from "./motion";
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
  /** Whether a vertical wheel turns a horizontal carousel. */
  readonly crossWheel: boolean;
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
/** A gesture moves the strip once it adds up to this (px): the last stray pixel of a momentum does not. */
const WHEEL_START = 3;
/**
 * How far a wheel still has to go, as a time at its speed (ms): the momentum of
 * a swipe dies away over about this long. The landing is chosen from it while
 * the strip still moves fast, not when the last deltas trickle past a stop.
 */
const WHEEL_CARRY = 250;
/** The spring of a wheel on a strip that lands, as in native scrolling (rad/s). */
const WHEEL_RATE = 12;
/** A press on a strip on its way to a clicked slide is a click for this long (ms): held longer, it has the strip. */
const TAP_HOLD = 180;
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
  /** The last thing that sent the strip somewhere was a click on a slide. */
  let chosen = false;
  /** A press on a strip on its way there, while it may still be the next click. */
  let tapped: PointerEvent | null = null;
  let tapTimer: ReturnType<typeof setTimeout> | null = null;

  let wheelTimer: ReturnType<typeof setTimeout> | null = null;
  /** A turn of the wheel on a strip that lands: when, which way, from where, how far, to which stop. */
  let turnTime = -Infinity;
  let turnWay = 0;
  /** It has turned the other way, and has not moved the strip yet. */
  let turnBack = false;
  /** How fast it turns (px/ms), smoothed over its last events. */
  let turnSpeed = 0;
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
    chosen = false;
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
    tapped = null;
    if (tapTimer !== null) clearTimeout(tapTimer);
    tapTimer = null;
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

  /** The press that may have been a click is not one: held, or moved, it has the strip. */
  function grab(): void {
    const e = tapped;
    if (!e) return;
    tapped = null;
    swallow = true;
    owner.onHold();
    motion.press(e.pointerId, along(e), across(e), e.timeStamp, e.pointerType !== "mouse");
  }

  /** Lets go without a release. */
  function drop(): void {
    if (held === null) return;
    // What may have been a click took nothing: the strip goes on.
    if (tapped) return endPress();
    motion.lift(0);
    swallow = false;
    endPress();
    letGo(0);
  }

  /** Lets go at the hand's speed. */
  function lift(time: number): void {
    if (held === null) return;
    // A click: the strip goes on, and the click says where to.
    if (tapped) return endPress();
    const speed = motion.lift(time) ?? 0;
    endPress();
    letGo(speed);
  }

  /** The strip goes where the hand is, once the press is a drag. */
  function follow(e: PointerEvent): void {
    if (held === null) return;
    if (tapped) {
      // Under the slop it may still be a click.
      if (Math.abs(along(e) - along(tapped)) < SLOP && Math.abs(across(e) - across(tapped)) < SLOP) return;
      grab();
    }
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
    // On a strip on its way to a clicked slide, a press may be the next click:
    // clicks in a row go on to the last one, and the strip does not stop
    // between them. It is a catch once it is held, or a drag once it moves.
    const again = chosen && motion.moving();
    // A press that stops a movement is not a choice of what is under it.
    swallow = !again && motion.moving();
    turnTime = -Infinity;
    held = e.pointerId;
    if (again) {
      tapped = e;
      tapTimer = setTimeout(grab, TAP_HOLD);
    } else {
      owner.onHold();
      // A finger or a pen across the axis pans the page. A mouse does not: its
      // flicks are the strip's at any angle.
      motion.press(held, along(e), across(e), e.timeStamp, e.pointerType !== "mouse");
    }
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
    // A click that is let through chooses what is under it.
    chosen = !swallow;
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

  /** A strip with nothing to land on has come to rest all the same. */
  function wheelDue(): void {
    wheelTimer = null;
    if (!motion.pressed() && !motion.moving()) scheduleIdle();
  }

  /**
   * A wheel on a strip that lands. The strip does not follow each delta, which
   * would leave it between two slides until the wheel is silent and then pull
   * it back: the deltas of a gesture add up, and it goes on a spring to the
   * stop they reach. The first stop in its way from the start, however little
   * it turned; further ones as the sum, and what its speed still carries it,
   * comes nearer to them than to the last.
   */
  function turnWheel(e: WheelEvent, delta: number): void {
    e.preventDefault();
    endPress();
    endWheel();
    const way = Math.sign(delta);
    const pixels = delta * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? state.containerSize : 1);
    const elapsed = e.timeStamp - turnTime;
    if (elapsed >= WHEEL_QUIET || way !== turnWay) {
      turnBack = way !== turnWay;
      turnWay = way;
      turnStart = turnTarget = motion.position();
      turnDelta = turnSpeed = 0;
    } else {
      // Several events in a frame are one step of the wheel, not a burst of speed.
      turnSpeed += (pixels / Math.max(elapsed, 8) - turnSpeed) * 0.3;
    }
    turnTime = e.timeStamp;
    turnDelta += pixels;
    if (Math.abs(turnDelta) < WHEEL_START) return;
    // Turned the other way: what it was doing is over, and it starts back from where it is.
    if (turnBack) {
      turnBack = false;
      motion.cancel();
    }
    let stop = stops.before(turnStart);
    for (let i = 0; i < MAX_STEPS && way * (stop - turnStart) <= 0; i++) stop = stops.next(stop, way);
    const reached = stops.nearest(turnStart + turnDelta + turnSpeed * WHEEL_CARRY);
    if (way * (reached - stop) > 0) stop = reached;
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
      // Across the axis the wheel is the page's, which it scrolls past the
      // carousel. A vertical one turns a horizontal carousel only when asked to.
      if (!isX || !owner.crossWheel) return;
      delta = cross;
    }
    if (!delta) return;
    chosen = false;
    if (owner.snap) {
      turnWheel(e, delta);
      return;
    }
    // Nothing to land on: the strip follows the wheel, and stays where it leaves it.
    e.preventDefault();
    endWheel();
    owner.onHold();
    const travel = motion.wheel(delta, e.deltaMode);
    if (travel !== null) motion.moveTo(motion.destination() + travel);
    else wheelTimer = setTimeout(wheelDue, WHEEL_QUIET);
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
      // The list was put on its first slide before this: that scroll ends too.
      scheduleIdle();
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
