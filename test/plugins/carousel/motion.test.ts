/**
 * vlist — carousel motion
 *
 * One position, moved by the hand, a spring, a release, a timed glide and the
 * wheel. No element: frames and the clock are the test's.
 *
 * Every test is serial: each owns `requestAnimationFrame`,
 * `cancelAnimationFrame` and `performance.now`, which are one per process.
 */

import { describe, expect, test } from "bun:test";
import { createMotion } from "../../../src/plugins/carousel/motion";
import type { Motion } from "../../../src/plugins/carousel/motion";
import { release } from "../../../src/plugins/carousel/release";

interface Rig {
  motion: Motion;
  /** Every position drawn, in order. */
  drawn: number[];
  rests(): number;
  /** Frames waiting to run. */
  pending(): number;
  /** Runs the waiting frames, `ms` later. */
  frame(ms?: number): void;
  /** Runs frames of 16 ms until none is waiting. Returns how many ran. */
  run(): number;
  now(): number;
  setReduced(value: boolean): void;
  setConnected(value: boolean): void;
}

/** A motion on a clock and frames the test runs. Restores the globals when `use` returns. */
function withRig(use: (rig: Rig) => void): void {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  const nowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  const frames = new Map<number, FrameRequestCallback>();
  let handle = 0;
  let now = 1000;
  let reduced = false;
  let connected = true;
  let rests = 0;
  globalThis.requestAnimationFrame = (fn: FrameRequestCallback): number => { frames.set(++handle, fn); return handle; };
  globalThis.cancelAnimationFrame = (id: number): void => { frames.delete(id); };
  Object.defineProperty(performance, "now", { configurable: true, value: (): number => now });
  const drawn: number[] = [];
  const motion: Motion = createMotion({
    reducedMotion: () => reduced,
    connected: () => connected,
    onFrame: () => { drawn.push(motion.position()); },
    onRest: () => { rests++; },
  });
  const frame = (ms = 16): void => {
    now += ms;
    const waiting = [...frames.values()];
    frames.clear();
    for (const fn of waiting) fn(now);
  };
  try {
    use({
      motion, drawn,
      rests: () => rests,
      pending: () => frames.size,
      frame,
      run: () => { let ran = 0; while (frames.size > 0 && ran < 2000) { frame(); ran++; } return ran; },
      now: () => now,
      setReduced: (value) => { reduced = value; },
      setConnected: (value) => { connected = value; },
    });
  } finally {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = caf;
    if (nowDescriptor) Object.defineProperty(performance, "now", nowDescriptor);
    else Reflect.deleteProperty(performance, "now");
  }
}

/** Drags from 500 towards the start of the screen: `step` px every `every` ms, `count` times. Returns the time of the last sample. */
function drag(motion: Motion, step: number, every: number, count: number, lock = false): number {
  let time = 0;
  let along = 500;
  motion.press(1, along, 0, time, lock);
  for (let i = 0; i < count; i++) {
    time += every;
    along -= step;
    motion.move(1, along, 0, time);
  }
  return time;
}

describe("carousel motion: the hand", () => {
  test.serial("a press that barely moves is not a drag; past the slop the strip is where the hand took it", () => withRig(({ motion, drawn }) => {
    motion.press(1, 100, 50, 0, false);
    expect(motion.pressed()).toBe(true);
    expect(motion.move(1, 97, 50, 10)).toBe(false);
    expect(motion.position()).toBe(0);
    expect(motion.tracking()).toBe(false);
    expect(drawn).toEqual([]);

    // Towards the start of the screen: the strip goes forward, by all the hand has travelled.
    expect(motion.move(1, 90, 50, 20)).toBe(true);
    expect(motion.tracking()).toBe(true);
    expect(motion.position()).toBe(10);
    expect(motion.move(1, 70, 50, 30)).toBe(true);
    expect(motion.position()).toBe(30);
    // And back with it.
    expect(motion.move(1, 120, 50, 40)).toBe(true);
    expect(motion.position()).toBe(-20);
    expect(drawn).toEqual([10, 30, -20]);
  }));

  test.serial("another pointer moves nothing", () => withRig(({ motion }) => {
    motion.press(1, 100, 0, 0, false);
    expect(motion.move(2, 40, 0, 10)).toBe(false);
    expect(motion.position()).toBe(0);
    expect(motion.pressed()).toBe(true);
  }));

  test.serial("a finger that goes across the axis gives the press up: the gesture is the page's", () => withRig(({ motion }) => {
    motion.press(1, 100, 100, 0, true);
    expect(motion.move(1, 98, 120, 10)).toBe(false);
    expect(motion.pressed()).toBe(false);
    // What follows of that gesture moves nothing.
    expect(motion.move(1, 40, 160, 20)).toBe(false);
    expect(motion.position()).toBe(0);
  }));

  test.serial("a finger mostly along the axis is a drag", () => withRig(({ motion }) => {
    motion.press(1, 100, 100, 0, true);
    expect(motion.move(1, 90, 105, 10)).toBe(true);
    expect(motion.position()).toBe(10);
  }));

  test.serial("a mouse is the strip's at any angle: across the axis it waits, and drags once it goes along", () => withRig(({ motion }) => {
    motion.press(1, 100, 100, 0, false);
    expect(motion.move(1, 98, 160, 10)).toBe(false);
    expect(motion.pressed()).toBe(true);
    expect(motion.move(1, 80, 200, 20)).toBe(true);
    expect(motion.position()).toBe(20);
  }));

  test.serial("letting go gives the hand's speed in px/s, forward when it went towards the start of the screen", () => withRig(({ motion }) => {
    const time = drag(motion, 10, 16, 6);
    expect(motion.lift(time)).toBeCloseTo(625, 6);
    expect(motion.pressed()).toBe(false);

    const back = drag(motion, -10, 16, 6);
    expect(motion.lift(back)).toBeCloseTo(-625, 6);
  }));

  test.serial("the speed is that of the last tenth of a second, not of the whole drag", () => withRig(({ motion }) => {
    // Slow for a while, then fast: it is thrown at the fast speed.
    let time = 0;
    let along = 500;
    motion.press(1, along, 0, time, false);
    for (let i = 0; i < 20; i++) { time += 16; along -= 1; motion.move(1, along, 0, time); }
    for (let i = 0; i < 8; i++) { time += 16; along -= 20; motion.move(1, along, 0, time); }
    const speed = motion.lift(time)!;
    expect(speed).toBeGreaterThan(1000);
    expect(speed).toBeLessThanOrEqual(1250);
  }));

  test.serial("a hand that stopped before letting go throws nothing", () => withRig(({ motion }) => {
    const time = drag(motion, 10, 16, 6);
    expect(motion.lift(time + 150)).toBe(0);
  }));

  test.serial("a press that never became a drag has no speed: it is a click", () => withRig(({ motion }) => {
    motion.press(1, 100, 0, 0, false);
    motion.move(1, 98, 0, 10);
    expect(motion.lift(20)).toBeNull();
  }));

  test.serial("a speed is never more than 8000 px/s", () => withRig(({ motion }) => {
    const time = drag(motion, 400, 16, 6);
    expect(motion.lift(time)).toBe(8000);
  }));

  test.serial("samples that share their time are read over the last few that span some", () => withRig(({ motion }) => {
    motion.press(1, 500, 0, 0, false);
    for (let i = 1; i <= 4; i++) motion.move(1, 500 - i * 10, 0, i * 16);
    // A burst at one time, as a coalesced move delivers them.
    for (let i = 5; i <= 8; i++) motion.move(1, 500 - i * 10, 0, 64);
    const speed = motion.lift(64)!;
    expect(speed).toBeGreaterThan(600);
    expect(Number.isFinite(speed)).toBe(true);
  }));

  test.serial("an end seen late: the hand has moved if its last sample is recent, or if a drag went on since an older one", () => withRig(({ motion }) => {
    const time = drag(motion, 10, 16, 6);
    const along = 500 - 60;
    expect(motion.moves(time + 50, along)).toBe(true);
    // Later, and the pointer is where it was: it had stopped.
    expect(motion.moves(time + 200, along)).toBe(false);
    // Later, and it is further on: it went on moving unseen.
    expect(motion.moves(time + 200, along - 30)).toBe(true);
    // Too late to tell.
    expect(motion.moves(time + 400, along - 30)).toBe(false);
  }));

  test.serial("a press on a moving strip stops it where it is", () => withRig(({ motion, frame, pending }) => {
    motion.moveTo(400);
    frame(); frame(); frame();
    const caught = motion.position();
    expect(caught).toBeGreaterThan(0);
    motion.press(1, 100, 0, 0, false);
    expect(motion.moving()).toBe(false);
    expect(pending()).toBe(0);
    expect(motion.position()).toBe(caught);
  }));
});

describe("carousel motion: the spring", () => {
  test.serial("goes to its target without passing it, nearer every frame, rests exactly on it and says so once", () => withRig(({ motion, drawn, run, rests, pending }) => {
    motion.moveTo(400);
    expect(motion.moving()).toBe(true);
    expect(motion.destination()).toBe(400);
    const frames = run();
    expect(frames).toBeGreaterThan(10);
    // Under a second at 60 frames a second.
    expect(frames).toBeLessThan(60);
    for (let i = 1; i < drawn.length; i++) {
      expect(drawn[i]!).toBeGreaterThanOrEqual(drawn[i - 1]!);
      expect(drawn[i]!).toBeLessThanOrEqual(400);
    }
    expect(motion.position()).toBe(400);
    expect(motion.moving()).toBe(false);
    expect(motion.destination()).toBe(400);
    expect(rests()).toBe(1);
    expect(pending()).toBe(0);
  }));

  test.serial("asked to go where it is, it is there: one draw, one rest, no frame", () => withRig(({ motion, drawn, rests, pending }) => {
    motion.jump(120);
    motion.moveTo(120);
    expect(drawn).toEqual([120, 120]);
    expect(rests()).toBe(2);
    expect(pending()).toBe(0);
    expect(motion.moving()).toBe(false);
  }));

  test.serial("sent further on its way, it keeps its speed instead of starting again from rest", () => withRig(({ motion, frame }) => {
    motion.moveTo(400);
    for (let i = 0; i < 5; i++) frame();
    const before = motion.position();
    frame();
    const step = motion.position() - before;
    expect(step).toBeGreaterThan(5);

    motion.moveTo(800);
    const from = motion.position();
    frame();
    // From rest a spring's first frame hardly moves; this one goes on as fast.
    expect(motion.position() - from).toBeGreaterThan(step * 0.9);
  }));

  test.serial("a slower rate takes longer to the same place", () => withRig(({ motion, frame, run }) => {
    motion.moveTo(400);
    for (let i = 0; i < 8; i++) frame();
    const fast = motion.position();
    motion.jump(0);
    motion.moveTo(400, 12);
    for (let i = 0; i < 8; i++) frame();
    expect(motion.position()).toBeLessThan(fast);
    run();
    expect(motion.position()).toBe(400);
  }));

  test.serial("a frame that comes late counts for 50 ms: a tab that slept does not jump to the end", () => {
    let late = 0;
    let capped = 0;
    withRig(({ motion, frame }) => { motion.moveTo(400); frame(); frame(1000); late = motion.position(); });
    withRig(({ motion, frame }) => { motion.moveTo(400); frame(); frame(50); capped = motion.position(); });
    expect(late).toBe(capped);
    expect(late).toBeGreaterThan(0);
    expect(late).toBeLessThan(400);
  });

  test.serial("stopped, it stays where it is and asks for no frame", () => withRig(({ motion, frame, pending }) => {
    motion.moveTo(400);
    frame(); frame(); frame();
    const at = motion.position();
    motion.cancel();
    expect(pending()).toBe(0);
    expect(motion.moving()).toBe(false);
    expect(motion.position()).toBe(at);
    expect(motion.destination()).toBe(at);
  }));

  test.serial("sent to no place, it stays where it is and asks for no frame", () => withRig(({ motion, run, pending }) => {
    motion.jump(120);
    for (const nowhere of [NaN, Infinity, -Infinity]) {
      motion.moveTo(nowhere);
      expect(pending()).toBe(0);
      expect(motion.moving()).toBe(false);
      expect(motion.position()).toBe(120);
      expect(motion.destination()).toBe(120);
    }
    // And one on its way keeps the place it was going to.
    motion.moveTo(400);
    motion.moveTo(NaN);
    expect(run()).toBeLessThan(600);
    expect(motion.position()).toBe(400);
  }));

  test.serial("what it moves has left the page: it stops, and says it rests", () => withRig(({ motion, frame, pending, rests, setConnected }) => {
    motion.moveTo(400);
    frame(); frame();
    const at = motion.position();
    setConnected(false);
    frame();
    expect(motion.moving()).toBe(false);
    expect(motion.position()).toBe(at);
    expect(pending()).toBe(0);
    expect(rests()).toBe(1);
  }));
});

describe("carousel motion: a glide in a given time", () => {
  test.serial("is where its easing says at each frame, arrives exactly on time and says it is done", () => withRig(({ motion, frame, rests, pending }) => {
    let done = 0;
    motion.glide(() => 320, 160, (t) => t, () => { done++; });
    expect(motion.destination()).toBe(320);
    for (let i = 1; i <= 9; i++) {
      frame();
      expect(motion.position()).toBeCloseTo(320 * (i * 16) / 160, 9);
      expect(done).toBe(0);
    }
    frame();
    expect(motion.position()).toBe(320);
    expect(done).toBe(1);
    expect(rests()).toBe(1);
    expect(pending()).toBe(0);
  }));

  test.serial("follows a target that moves on its way", () => withRig(({ motion, frame, run }) => {
    let target = 320;
    motion.glide(() => target, 160, (t) => t);
    for (let i = 0; i < 5; i++) frame();
    target = 480;
    run();
    expect(motion.position()).toBe(480);
  }));

  test.serial("no time, or nowhere to go: it is there at once, and done", () => withRig(({ motion, pending }) => {
    let done = 0;
    motion.glide(() => 200, 0, (t) => t, () => { done++; });
    expect(motion.position()).toBe(200);
    motion.glide(() => 200, 300, (t) => t, () => { done++; });
    expect(done).toBe(2);
    expect(pending()).toBe(0);
  }));
});

describe("carousel motion: a release", () => {
  test.serial("a throw is played on the clock and lands exactly on its stop", () => withRig(({ motion, drawn, frame, run, rests }) => {
    const thrown = release({ position: 0, velocity: 1000, landing: 286 });
    motion.letGo(thrown, 286);
    expect(motion.destination()).toBe(286);
    frame();
    expect(motion.position()).toBeCloseTo(thrown.at(0.016), 9);
    frame();
    expect(motion.position()).toBeCloseTo(thrown.at(0.032), 9);
    run();
    expect(motion.position()).toBe(286);
    for (let i = 1; i < drawn.length; i++) expect(drawn[i]!).toBeGreaterThanOrEqual(drawn[i - 1]!);
    expect(rests()).toBe(1);
  }));

  test.serial("a coast ends where its speed carried it", () => withRig(({ motion, run }) => {
    motion.jump(500);
    const coast = release({ position: 500, velocity: 1200, landing: null });
    motion.letGo(coast, null);
    expect(motion.destination()).toBe(coast.at(coast.duration));
    run();
    expect(motion.position()).toBe(coast.at(coast.duration));
    expect(motion.position()).toBeGreaterThan(700);
  }));

  test.serial("with nothing to play it is on its stop at once", () => withRig(({ motion, pending, rests }) => {
    motion.jump(280);
    motion.letGo({ duration: 0, at: () => 280 }, 286);
    expect(motion.position()).toBe(286);
    expect(pending()).toBe(0);
    expect(rests()).toBe(2);
  }));
});

describe("carousel motion: the coordinates move under it", () => {
  test.serial("a spring goes on to the same place, a lap away", () => withRig(({ motion, frame, run }) => {
    motion.moveTo(400);
    frame(); frame(); frame();
    const at = motion.position();
    motion.shift(-4000);
    expect(motion.position()).toBe(at - 4000);
    expect(motion.destination()).toBe(-3600);
    const before = motion.position();
    frame();
    // Still going forward, as fast: the fold is not a stop.
    expect(motion.position()).toBeGreaterThan(before + 5);
    run();
    expect(motion.position()).toBe(-3600);
  }));

  test.serial("a throw and a glide land a lap away too", () => withRig(({ motion, frame, run }) => {
    motion.letGo(release({ position: 0, velocity: 1000, landing: 286 }), 286);
    frame(); frame();
    motion.shift(-4000);
    run();
    expect(motion.position()).toBe(-3714);

    motion.jump(0);
    motion.glide(() => 320, 160, (t) => t);
    frame(); frame();
    motion.shift(4000);
    expect(motion.position()).toBeCloseTo(4064, 9);
    run();
    expect(motion.position()).toBe(4320);
  }));

  test.serial("a drag goes on from there with the hand", () => withRig(({ motion }) => {
    motion.press(1, 100, 0, 0, false);
    motion.move(1, 80, 0, 10);
    motion.shift(-4000);
    expect(motion.position()).toBe(-3980);
    motion.move(1, 70, 0, 20);
    expect(motion.position()).toBe(-3970);
  }));
});

describe("carousel motion: reduced motion", () => {
  test.serial("a spring, a glide and a release are at their end at once", () => withRig(({ motion, pending, setReduced }) => {
    setReduced(true);
    motion.moveTo(400);
    expect(motion.position()).toBe(400);
    let done = 0;
    motion.glide(() => 800, 300, (t) => t, () => { done++; });
    expect(motion.position()).toBe(800);
    expect(done).toBe(1);
    motion.letGo(release({ position: 800, velocity: 1000, landing: 1086 }), 1086);
    expect(motion.position()).toBe(1086);
    expect(pending()).toBe(0);
    expect(motion.moving()).toBe(false);
  }));
});

describe("carousel motion: the wheel on a strip with nothing to land on", () => {
  test.serial("pixels move it at once, and stop what was moving it", () => withRig(({ motion, drawn, frame, pending }) => {
    expect(motion.wheel(30, 0)).toBeNull();
    expect(motion.position()).toBe(30);
    expect(motion.wheel(-12, 0)).toBeNull();
    expect(motion.position()).toBe(18);
    expect(drawn).toEqual([30, 18]);

    motion.moveTo(400);
    frame(); frame();
    motion.wheel(5, 0);
    expect(motion.moving()).toBe(false);
    expect(pending()).toBe(0);
  }));

  test.serial("lines and pages ask for a distance and move nothing themselves", () => withRig(({ motion, drawn }) => {
    expect(motion.wheel(3, 1)).toBe(40);
    expect(motion.wheel(-3, 1)).toBe(-40);
    expect(motion.wheel(1, 2)).toBe(320);
    expect(motion.wheel(-1, 2)).toBe(-320);
    expect(motion.position()).toBe(0);
    expect(drawn).toEqual([]);
  }));
});
