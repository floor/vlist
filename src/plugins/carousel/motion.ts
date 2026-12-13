/**
 * vlist — carousel motion
 *
 * One logical position: the hand, the throw, the spring, the wheel and a timed
 * glide all move it, one at a time. It knows nothing of what it moves: no
 * layout, no element, no axis, no stops. The strip has no ends (a carousel
 * wraps), so nothing is clamped; its owner folds the position by whole laps and
 * says so through `shift`, which a movement in flight survives.
 *
 * Adapted from material's carousel (github.com/floor/material,
 * src/components/carousel/engine/core.ts at 69bb729e6), itself adapted from
 * vlist's src/synthetic. MIT, Copyright (c) 2026 Floor IO.
 */

import { REST_DISTANCE, REST_SPEED, SETTLE_RATE, type ReleaseMotion } from "./release";

export interface MotionOptions {
  reducedMotion: () => boolean;
  /** Whether a movement goes on: not once what it moves has left the page. */
  connected: () => boolean;
  /** The position has changed: draw it. */
  onFrame: () => void;
  /** A movement has come to its end. */
  onRest: () => void;
}

export interface Motion {
  position(): number;
  /** Where a movement is going; the position when there is none. */
  destination(): number;
  moving(): boolean;
  pressed(): boolean;
  tracking(): boolean;
  /** Whether a press that ends here has moved: its last sample is recent, or a drag has gone on from one less so. */
  moves(now: number, along: number): boolean;
  /** Stops where it is. */
  cancel(): void;
  /** Goes to a position at once. */
  jump(value: number): void;
  /** Goes to a position on a spring; a spring already running keeps its speed. */
  moveTo(to: number, rate?: number): void;
  /** Goes to a position in a given time, on an easing. */
  glide(to: () => number, milliseconds: number, ease: (t: number) => number, done?: () => void): void;
  /** Lets go on a motion of the owner's: to land somewhere, or where it ends. */
  letGo(motion: ReleaseMotion, landing: number | null): void;
  /** Moves the coordinates under what is happening: a drag, a spring, a throw or a glide goes on from there. */
  shift(by: number): void;
  /** A press. A locked one that goes across the axis is the page's. */
  press(id: number, along: number, across: number, time: number, lock: boolean): void;
  /** A move of the pressed pointer. Returns whether the position follows it. */
  move(id: number, along: number, across: number, time: number): boolean;
  /** Ends a press, and returns the hand's speed (px/s) if it was a drag, else null. */
  lift(time: number): number | null;
  /** Whether the wheel's gesture looks like notches: each a whole number of its first one, which is not small. */
  notched(): boolean;
  /** Where a wheel gesture of one event so far began at rest, or null. */
  lone(): number | null;
  /**
   * A turn of the wheel along the axis. Pixels move it at once. Lines and
   * pages return how far they ask to go, for a stop to be found.
   */
  wheel(delta: number, mode: number, time: number): number | null;
}

/** Travel (px) before a press is a drag. */
const SLOP = 6;
/** A press that moves this much more across the axis is not for it, when it is locked. */
const LOCK = 1.2;
const MAX_VELOCITY = 8000;
/** The hand's speed is that of its last samples (ms). */
const SAMPLE = 100;
/** An unseen end this long (ms) after the last sample says nothing of the hand. */
const LATE = 250;
/** A wheel silent for this long (ms) starts again from rest, and is read again. */
const WHEEL_GAP = 100;
/** A gesture whose first pixel delta is from here on may be a wheel's notches. */
export const WHEEL_NOTCH = 30;
/** Samples of the hand kept: a ring, so a drag allocates nothing. */
const TRAIL = 64;

const IDLE = 0, PENDING = 1, TRACKING = 2, MOVING = 3;

export function createMotion(options: MotionOptions): Motion {
  let position = 0;
  let velocity = 0;
  let phase = IDLE;
  let pointer: number | null = null;
  let locked = false;
  let startAlong = 0;
  let startAcross = 0;
  let lastAlong = 0;
  const times = new Float64Array(TRAIL);
  const alongs = new Float64Array(TRAIL);
  let head = 0;
  let samples = 0;
  let frame = 0;
  /** The time a spring was last drawn at: a spring that takes over loses none. */
  let clock: number | null = null;
  let wheelTime: number | null = null;
  /** The first delta of a gesture that may be notches, or 0. */
  let notch = 0;
  /** Where a gesture of one event so far began at rest, or null. */
  let lone: number | null = null;
  /** How far the coordinates have moved under a throw or a glide since it began. */
  let shifted = 0;
  let target = 0;

  const sample = (time: number, along: number): void => {
    times[head] = time;
    alongs[head] = along;
    head = (head + 1) % TRAIL;
    if (samples < TRAIL) samples++;
  };
  /** The slot of the sample `back` before the latest. */
  const slot = (back: number): number => (head - 1 - back + 2 * TRAIL) % TRAIL;

  const cancel = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    velocity = 0;
    clock = null;
    shifted = 0;
    pointer = null;
    phase = IDLE;
  };

  // Drawing can start another movement, which is not at rest.
  const rest = (): void => {
    if (phase === IDLE) options.onRest();
  };

  const jump = (value: number): void => {
    cancel();
    position = target = value;
    options.onFrame();
    rest();
  };

  /** Runs a step every frame until it says the movement is over. */
  const run = (step: (now: number) => boolean, done?: () => void): void => {
    const tick = (now: number): void => {
      frame = 0;
      if (!options.connected()) {
        cancel();
        options.onRest();
        return;
      }
      const over = step(now);
      if (over) {
        const end = target;
        cancel();
        position = end;
      } else {
        frame = requestAnimationFrame(tick);
      }
      options.onFrame();
      if (over) {
        done?.();
        rest();
      }
    };
    frame = requestAnimationFrame(tick);
  };

  const moveTo = (to: number, rate: number = SETTLE_RATE): void => {
    const speed = velocity;
    const since = clock;
    cancel();
    target = to;
    if (options.reducedMotion() || target === position) {
      jump(target);
      return;
    }
    velocity = speed;
    clock = since;
    phase = MOVING;
    run((now: number): boolean => {
      const time = clock === null ? 0 : Math.max(0, Math.min(0.05, (now - clock) / 1000));
      clock = now;
      const offset = position - target;
      const carry = velocity + rate * offset;
      const decay = Math.exp(-rate * time);
      position = target + (offset + carry * time) * decay;
      velocity = (velocity - rate * carry * time) * decay;
      return Math.abs(position - target) < REST_DISTANCE && Math.abs(velocity) < REST_SPEED;
    });
  };

  /** Whether the hand's last sample is this recent, on the event clock. */
  const fresh = (now: number, within: number = SAMPLE): boolean =>
    samples > 0 && now - times[slot(0)]! <= within;

  /** The hand's speed at its release, from the event clock: px/s. */
  const handSpeed = (now: number): number => {
    // A rest before the release does not throw.
    if (!fresh(now)) return 0;
    const latest = slot(0);
    let from = latest;
    for (let back = samples - 1; back > 0; back--) {
      if (now - times[slot(back)]! <= SAMPLE) {
        from = slot(back);
        break;
      }
    }
    // A burst of samples that share their time: the last few that do span some.
    if (times[latest]! - times[from]! < 20) from = slot(Math.min(samples - 1, 7));
    const span = times[latest]! - times[from]!;
    const speed = span > 0 ? ((alongs[from]! - alongs[latest]!) / span) * 1000 : 0;
    return Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, speed));
  };

  return {
    position: (): number => position,
    destination: (): number => phase === MOVING ? target : position,
    moving: (): boolean => phase === MOVING,
    pressed: (): boolean => pointer !== null,
    tracking: (): boolean => phase === TRACKING,
    moves: (now: number, along: number): boolean =>
      fresh(now) || (fresh(now, LATE) && phase === TRACKING && Math.abs(along - lastAlong) >= SLOP),
    cancel,
    jump,
    moveTo,

    glide(to: () => number, milliseconds: number, ease: (t: number) => number, done?: () => void): void {
      cancel();
      target = to();
      if (options.reducedMotion() || !(milliseconds > 0) || target === position) {
        jump(target);
        done?.();
        return;
      }
      const from = position;
      phase = MOVING;
      const startedAt = performance.now();
      run((): boolean => {
        const t = Math.min(1, Math.max(0, (performance.now() - startedAt) / milliseconds));
        // The target can be a moving one, and the coordinates can have folded under it.
        const travel = to() - from;
        target = from + travel + shifted;
        position = from + travel * ease(t) + shifted;
        return t >= 1;
      }, done);
    },

    letGo(motion: ReleaseMotion, landing: number | null): void {
      cancel();
      target = landing ?? motion.at(motion.duration);
      if (options.reducedMotion() || !(motion.duration > 0)) {
        jump(landing ?? position);
        return;
      }
      phase = MOVING;
      // The release's own clock, read when the frame runs: the frame's time can
      // be earlier than the release.
      const releasedAt = performance.now();
      run((): boolean => {
        const t = Math.max(0, (performance.now() - releasedAt) / 1000);
        if (t >= motion.duration) return true;
        position = motion.at(t) + shifted;
        return false;
      });
    },

    shift(by: number): void {
      position += by;
      target += by;
      if (phase === MOVING) shifted += by;
    },

    press(id: number, along: number, across: number, time: number, lock: boolean): void {
      cancel();
      pointer = id;
      locked = lock;
      startAlong = lastAlong = along;
      startAcross = across;
      head = samples = 0;
      sample(time, along);
      phase = PENDING;
    },

    move(id: number, along: number, across: number, time: number): boolean {
      if (id !== pointer) return false;
      sample(time, along);
      if (phase === PENDING) {
        const forward = Math.abs(along - startAlong);
        const sideways = Math.abs(across - startAcross);
        if ((locked ? Math.max(forward, sideways) : forward) < SLOP) return false;
        // Across: the press is over.
        if (locked && sideways > forward * LOCK) {
          phase = IDLE;
          pointer = null;
          return false;
        }
        phase = TRACKING;
      }
      position += lastAlong - along;
      lastAlong = along;
      options.onFrame();
      return true;
    },

    lift(time: number): number | null {
      const dragged = phase === TRACKING;
      pointer = null;
      phase = IDLE;
      return dragged ? handSpeed(time) : null;
    },

    notched: (): boolean => notch > 0,
    lone: (): number | null => lone,

    wheel(delta: number, mode: number, time: number): number | null {
      lone = null;
      if (wheelTime === null || time - wheelTime > WHEEL_GAP) {
        if (phase === IDLE) lone = position;
        if (wheelTime !== null) cancel();
        notch = mode || Math.abs(delta) < WHEEL_NOTCH ? 0 : Math.abs(delta);
      }
      wheelTime = time;
      if (mode === 0) {
        const notches = Math.abs(delta) / notch;
        if (!(notches > 0.5 && Math.abs(notches - Math.round(notches)) <= 0.02)) notch = 0;
        cancel();
        position += delta;
        options.onFrame();
        return null;
      }
      const step = mode === 2 ? 320 : 40;
      return step * Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta) / step));
    },
  };
}
