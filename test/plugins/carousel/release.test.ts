/**
 * vlist — carousel release
 *
 * The motion of a strip that has been let go, as functions of time: a throw
 * to a stop, a settle on a spring, and a coast where there is nothing to land
 * on. Adapted from material's release tests.
 */

import { describe, expect, test } from "bun:test";
import { FLING_SPEED, REST_DISTANCE, REST_SPEED, flingDistance, release } from "../../../src/plugins/carousel/release";

/** A throw takes three times as long as its distance at the hand's speed. */
const throwTime = (position: number, velocity: number, landing: number): number =>
  (3 * Math.abs(landing - position)) / Math.abs(velocity);

describe("carousel release: a throw to a stop", () => {
  test("starts at the hand's speed, only slows, never turns back and ends exactly on its stop", () => {
    for (const [position, velocity, landing] of [
      [200, 500, 286],
      [200, 700, 286],
      [200, 1000, 286],
      [200, 2000, 858],
      [572, -800, 286],
      [858, -1500, 286],
    ] as const) {
      const motion = release({ position, velocity, landing });
      expect(motion.duration).toBeCloseTo(throwTime(position, velocity, landing), 9);
      expect(motion.at(0)).toBe(position);
      expect(motion.at(-1)).toBe(position);
      expect(motion.at(motion.duration)).toBe(landing);
      expect(motion.at(motion.duration + 5)).toBe(landing);

      const dt = 1e-6;
      const startSpeed = (motion.at(dt) - motion.at(0)) / dt;
      expect(Math.abs(startSpeed - velocity) / Math.abs(velocity)).toBeLessThan(0.01);

      const way = Math.sign(landing - position);
      let before: number = position;
      let speedBefore = Math.abs(velocity) * 1.0001;
      for (let i = 1; i <= 100; i++) {
        const t = (motion.duration * i) / 100;
        const at = motion.at(t);
        expect((at - before) * way).toBeGreaterThanOrEqual(0);
        const speed = Math.abs((motion.at(Math.min(motion.duration, t + dt)) - motion.at(Math.max(0, t - dt))) / (2 * dt));
        expect(speed).toBeLessThanOrEqual(speedBefore + 1e-4);
        before = at;
        speedBefore = speed;
      }
    }
  });

  test("a throw that would last over two seconds, a slow release and one away from the stop settle instead", () => {
    // At 1000 px/s a throw lasts 3 × gap / 1000: two seconds at 666 px.
    expect(release({ position: 0, velocity: 1000, landing: 666 }).duration).toBeCloseTo(1.998, 9);
    expect(release({ position: 0, velocity: 1000, landing: 667 }).duration).not.toBeCloseTo(2.001, 3);
    expect(release({ position: 0, velocity: 1000, landing: 667 }).duration).toBeLessThanOrEqual(1);
    // Under the fling speed: its throw would last 3 × 50 / 399 s.
    const slow = release({ position: 0, velocity: FLING_SPEED - 1, landing: 50 });
    expect(slow.duration).not.toBeCloseTo(throwTime(0, FLING_SPEED - 1, 50), 3);
    // Let go the other way: it comes back on the spring.
    const away = release({ position: 100, velocity: -1000, landing: 286 });
    expect(away.duration).not.toBeCloseTo(throwTime(100, -1000, 286), 3);
    expect(away.at(away.duration)).toBe(286);
  });
});

describe("carousel release: a settle on the spring", () => {
  test("starts at the hand's speed, comes to rest on its stop within a second, and goes straight when let go towards it", () => {
    for (const [position, velocity, landing] of [
      [126, 0, 0],
      [126, -15, 0],
      [260, -250, 0],
      [240, 200, 286],
      [0, 1000, 700],
      [200, -600, 286],
    ] as const) {
      const motion = release({ position, velocity, landing });
      expect(motion.duration).toBeGreaterThan(0);
      expect(motion.duration).toBeLessThanOrEqual(1);
      expect(motion.at(0)).toBe(position);
      expect(motion.at(motion.duration)).toBe(landing);
      expect(motion.at(motion.duration + 1)).toBe(landing);

      const dt = 1e-6;
      const startSpeed = (motion.at(dt) - motion.at(0)) / dt;
      if (velocity === 0) expect(Math.abs(startSpeed)).toBeLessThan(5);
      else expect(Math.abs(startSpeed - velocity) / Math.abs(velocity)).toBeLessThan(0.01);

      // At rest when it ends: no jump onto the stop, and no speed left to see.
      const nearEnd = Math.max(0, motion.duration - 1e-4);
      expect(Math.abs(motion.at(nearEnd) - landing)).toBeLessThanOrEqual(REST_DISTANCE + 0.05);
      expect(Math.abs((motion.at(nearEnd) - motion.at(nearEnd - dt)) / dt)).toBeLessThanOrEqual(REST_SPEED + 0.5);

      // No bounce: let go at rest or gently towards the stop, it never backs away from it.
      if (velocity * (landing - position) >= 0 && Math.abs(velocity) <= 20 * Math.abs(landing - position)) {
        const way = Math.sign(landing - position);
        let before: number = position;
        for (let i = 1; i <= 80; i++) {
          const at = motion.at((motion.duration * i) / 80);
          expect((at - before) * way).toBeGreaterThanOrEqual(-1e-9);
          before = at;
        }
      }
    }
  });

  test("rests within a second from anywhere inside a slide, at any speed under a throw's", () => {
    const slide = 760;
    for (const gap of [0, 1, 10, 50, 126, 260, 380, 572, slide]) {
      for (const velocity of [-2000, -1000, -400, -200, -15, 0, 15, 200, 399]) {
        const motion = release({ position: slide - gap, velocity, landing: slide });
        expect(motion.duration).toBeLessThanOrEqual(1);
        expect(motion.at(motion.duration)).toBe(slide);
      }
    }
  });

  test("already on its stop and still: there is nothing to play", () => {
    const motion = release({ position: 286, velocity: 0, landing: 286 });
    expect(motion.duration).toBe(0);
    expect(motion.at(0)).toBe(286);
    expect(motion.at(1)).toBe(286);
  });
});

describe("carousel release: a coast with nothing to land on", () => {
  test("a slow release stays where it is", () => {
    for (const velocity of [0, -350, FLING_SPEED - 1]) {
      const motion = release({ position: 200, velocity, landing: null });
      expect(motion.duration).toBe(0);
      expect(motion.at(0)).toBe(200);
      expect(motion.at(1)).toBe(200);
    }
  });

  test("a throw goes as far either way, starts at the hand's speed and only slows", () => {
    const forward = release({ position: 500, velocity: 1200, landing: null });
    const backward = release({ position: 500, velocity: -1200, landing: null });
    expect(forward.duration).toBeGreaterThan(0);
    expect(forward.duration).toBeCloseTo(backward.duration, 9);

    const travel = forward.at(forward.duration) - 500;
    expect(travel).toBeGreaterThan(200);
    expect(500 - backward.at(backward.duration)).toBeCloseTo(travel, 9);
    // A wrap has no end to stop at: it is not clamped to any.
    expect(release({ position: 80, velocity: -1200, landing: null }).at(10)).toBeCloseTo(80 - travel, 9);

    const dt = 1e-5;
    expect(Math.abs((forward.at(dt) - forward.at(0)) / dt - 1200) / 1200).toBeLessThan(0.01);
    expect(Math.abs((backward.at(dt) - backward.at(0)) / dt + 1200) / 1200).toBeLessThan(0.01);

    let before = 500;
    let stepBefore = Infinity;
    for (let i = 1; i <= 100; i++) {
      const at = forward.at((forward.duration * i) / 100);
      expect(at).toBeGreaterThanOrEqual(before);
      // The last step lands on the resting place, a hair short of the curve.
      if (i < 100) expect(at - before).toBeLessThanOrEqual(stepBefore + 1e-9);
      stepBefore = at - before;
      before = at;
    }
  });

  test("a faster throw goes further", () => {
    let before = 0;
    for (const velocity of [400, 800, 1600, 3200, 8000]) {
      const distance = flingDistance(velocity);
      expect(distance).toBeGreaterThan(before);
      before = distance;
    }
    expect(flingDistance(-1600)).toBe(flingDistance(1600));
    expect(flingDistance(0)).toBe(0);
  });
});

describe("carousel release: any input", () => {
  test("is finite, and the same position at the same time, for zero, tiny, huge, negative and reversed inputs", () => {
    const positions = [0, -0, 1e-12, -1e-12, 100, -100, 1e6, 1e100, 1e300, -1e300];
    const velocities = [0, -0, 1e-15, -1e-15, 1, -1, 399, 400, -400, 1200, -1200, 1e9, -1e9, 1e200, -1e200, 1e300, -1e300];
    const landings: Array<number | null> = [null, 0, -0, 1e-12, 286, -286, 1e6, 1e300, -1e300];
    const times = [-10, 0, 1e-9, 0.016, 0.1, 0.5, 1, 2, 100, 1e100];

    for (const position of positions) {
      for (const velocity of velocities) {
        for (const landing of landings) {
          const motion = release({ position, velocity, landing });
          expect(Number.isFinite(motion.duration)).toBe(true);
          expect(motion.duration).toBeGreaterThanOrEqual(0);
          for (const t of times) {
            const at = motion.at(t);
            expect(Number.isFinite(at)).toBe(true);
            // Whatever the frame rate: asked again, it is where it was.
            expect(motion.at(t)).toBe(at);
          }
        }
      }
    }
    expect(Number.isFinite(flingDistance(1e300))).toBe(true);
  });
});
