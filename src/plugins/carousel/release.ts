/**
 * vlist — carousel release
 *
 * The motion of a release, as pure functions of time: no frame, no element.
 * A throw goes to its stop and only loses speed on the way, a slow release
 * settles on a spring without bounce, and a strip with nothing to land on
 * coasts as far as its speed carries it.
 *
 * Adapted from material's carousel (github.com/floor/material,
 * src/components/carousel/engine/release.ts at 69bb729e6), MIT,
 * Copyright (c) 2026 Floor IO.
 */

/** Where the strip is at `t` seconds, and when it is there for good. */
export interface ReleaseMotion {
  /** Seconds until the motion is over. */
  duration: number;
  /** The position `t` seconds after the release. */
  at: (t: number) => number;
}

export interface ReleaseInput {
  position: number;
  /** px/s, positive towards the end of the strip. */
  velocity: number;
  /** The stop to land on, or null to coast freely. */
  landing: number | null;
}

/** A release at this speed or faster (px/s) is a throw. */
export const FLING_SPEED = 400;
/** A throw that would take longer than this (s) settles on a spring instead. */
const LONGEST_THROW = 2;
/** The settling spring, critically damped (rad/s). */
export const SETTLE_RATE = 20;
/** Within this distance (px) and speed (px/s) of its stop a spring is at rest. */
export const REST_DISTANCE = 0.5;
export const REST_SPEED = 5;
/** A coast has stopped once it is this slow (px/s). */
const COAST_REST = 20;

const FLING_RATE = Math.log(0.78) / Math.log(0.9);
const FLING_DECELERATION = 0.015 * 9.80665 * 39.37 * 160 * 0.84;

/** How far Compose's spline decay carries a speed, at unit density. */
export function flingDistance(velocity: number): number {
  const speed = Math.abs(velocity);
  if (!(speed > 0)) return 0;
  const raw = FLING_DECELERATION * Math.exp((FLING_RATE / (FLING_RATE - 1)) * Math.log((0.35 * speed) / FLING_DECELERATION));
  return Number.isFinite(raw) && raw < 1e150 ? raw : 1e150;
}

/**
 * The curve of a throw towards its stop: it starts at the hand's speed, only
 * loses speed and reaches the stop at rest. This is the one place that curve
 * lives. Another curve replaces this function.
 */
function towardSnap(position: number, landing: number, speed: number): ReleaseMotion {
  const delta = landing - position;
  const duration = (3 * Math.abs(delta)) / speed;
  return {
    duration,
    at: (t: number): number => !(t > 0) ? position : t >= duration ? landing : landing - delta * (1 - t / duration) ** 3,
  };
}

/** Coasting on an exponential decay: a strip without stops has no ends either. */
function coast(position: number, velocity: number): ReleaseMotion {
  const speed = Math.abs(velocity);
  if (speed < FLING_SPEED) return { duration: 0, at: (): number => position };
  const distance = flingDistance(speed);
  const tau = distance / speed;
  const way = Math.sign(velocity);
  const final = position + way * distance * (1 - COAST_REST / speed);
  const duration = tau * Math.log(speed / COAST_REST);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    at: (t: number): number => !(t > 0) ? position : t >= duration ? final
      : position - way * distance * Math.expm1(-t / tau),
  };
}

/** Compose's spring without bounce, from the hand's speed. */
function settle(position: number, velocity: number, landing: number): ReleaseMotion {
  const offset = position - landing;
  const carry = velocity + SETTLE_RATE * offset;
  const distanceAt = (t: number): number => {
    const decay = Math.exp(-SETTLE_RATE * t);
    return offset * decay + carry * t * decay;
  };
  const rests = (t: number): boolean => {
    const decay = Math.exp(-SETTLE_RATE * t);
    const timed = t * decay;
    return Math.abs(offset * decay + carry * timed) <= REST_DISTANCE
      && Math.abs(velocity * decay - carry * (SETTLE_RATE * timed)) <= REST_SPEED;
  };
  // The spring can pass through its stop once, at speed: it rests after that turn.
  const turn = carry !== 0 && Number.isFinite(carry) ? Math.max(0, velocity / (SETTLE_RATE * carry)) : 0;
  let low = rests(turn) ? 0 : turn;
  let high = !Number.isFinite(offset) || !Number.isFinite(carry) || (rests(0) && rests(turn)) ? 0 : Math.max(low + 0.05, 1);
  while (high > 0 && high < 35 && !rests(high)) high *= 2;
  for (let i = 0; high > 0 && i < 32; i++) {
    if (rests((low + high) / 2)) high = (low + high) / 2;
    else low = (low + high) / 2;
  }
  const duration = high;
  return {
    duration,
    at: (t: number): number => !(t > 0) ? position : t >= duration ? landing : landing + distanceAt(t),
  };
}

/** The motion of a strip let go at a speed: to its landing, or as far as it coasts. */
export function release({ position, velocity, landing }: ReleaseInput): ReleaseMotion {
  if (landing === null) return coast(position, velocity);
  const speed = Math.abs(velocity);
  const delta = landing - position;
  if (speed >= FLING_SPEED && delta !== 0 && Math.sign(delta) === Math.sign(velocity)) {
    const curve = towardSnap(position, landing, speed);
    if (curve.duration <= LONGEST_THROW) return curve;
  }
  return settle(position, velocity, landing);
}
