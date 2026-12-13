/**
 * vlist — carousel keylines
 *
 * The Material 3 carousel layouts. Keylines say where slides sit along the
 * strip and how large they are at rest: an anchor just outside each edge, then
 * the large, medium and small slots. A slide interpolates between the two
 * keylines around it as it moves, so it grows into the large slot and shrinks
 * out of it. How many slots of each size fit, and how wide each is, is chosen
 * for the container: every combination is fitted to the space and the one whose
 * large size lands closest to its target wins.
 *
 * A carousel wraps, so the keylines are the same from end to end: there is no
 * first or last slide for them to shift to.
 *
 * Adapted from material's carousel (github.com/floor/material,
 * src/components/carousel/{arrangement,keylines,strategy}.ts and
 * engine/geometry.ts at 69bb729e6), itself ported from the Compose Material 3
 * carousel (Arrangement.kt, Keylines.kt, KeylineList.kt, Strategy.kt). MIT,
 * Copyright (c) 2026 Floor IO.
 */

/** The layouts that are laid out on keylines. */
export type KeylineVariant = "multi" | "hero" | "hero-center";

export interface Keyline {
  size: number;
  /** Centre of the slide along the axis, in container coordinates. */
  offset: number;
  /** Centre the slide would have if every slide were large. */
  unadjustedOffset: number;
  isFocal: boolean;
  isAnchor: boolean;
}

export interface KeylineRules {
  /** A small slide is at least this wide. Material: 40dp. */
  minSmallSize: number;
  /** And at most this wide. Material: 56dp. */
  maxSmallSize: number;
}

export interface KeylineLayout {
  readonly keylines: readonly Keyline[];
  /** Size of a large slide: the unit every slide is measured in before adjustment. */
  readonly itemSize: number;
  /** Distance from one stop to the next: a large slide and the gap after it. */
  readonly pitch: number;
  /** Where the strip is, from the first slide's own start, when that slide is on the first focal keyline. */
  readonly lead: number;
  /** The smallest and the largest keyline, anchors included. */
  readonly minSize: number;
  readonly maxSize: number;
  /** Where a slide can show, as the centres it would have if every slide were large. */
  readonly from: number;
  readonly to: number;
}

/** Where a slide is drawn. */
export interface Placed {
  /** Visible size of the slide along the axis. */
  size: number;
  /** Centre of the visible part, in container coordinates. */
  center: number;
}

/** The anchors sit just outside the container, this wide. */
const ANCHOR_SIZE = 10;
/** A medium slide may grow or shrink by this share of its size to help the large ones reach their target. */
const MEDIUM_FLEX = 0.1;
/** A medium slide wider than this share of a large one is cut differently when nothing morphs. */
const MEDIUM_LARGE_THRESHOLD = 0.85;

// ── Arrangement ─────────────────────────────────────────────────

interface Arrangement {
  priority: number;
  smallSize: number;
  smallCount: number;
  mediumSize: number;
  mediumCount: number;
  largeSize: number;
  largeCount: number;
}

interface ArrangementOptions {
  availableSpace: number;
  gap: number;
  targetSmallSize: number;
  minSmallSize: number;
  maxSmallSize: number;
  smallCounts: readonly number[];
  targetMediumSize: number;
  mediumCounts: readonly number[];
  targetLargeSize: number;
  largeCounts: readonly number[];
}

function slotCount(a: Arrangement): number {
  return a.largeCount + a.mediumCount + a.smallCount;
}

function cost(a: Arrangement, targetLargeSize: number): number {
  const ordered = a.largeCount > 0 && a.smallCount > 0
    ? a.mediumCount > 0 ? a.largeSize > a.mediumSize && a.mediumSize > a.smallSize : a.largeSize > a.smallSize
    : true;
  return ordered ? Math.abs(targetLargeSize - a.largeSize) * a.priority : Number.MAX_VALUE;
}

function fit(priority: number, o: ArrangementOptions, smallCount: number, mediumCount: number, largeCount: number): Arrangement {
  const space = o.availableSpace - (largeCount + mediumCount + smallCount - 1) * o.gap;

  let small = Math.min(Math.max(o.targetSmallSize, o.minSmallSize), o.maxSmallSize);
  const delta = space - (o.targetLargeSize * largeCount + o.targetMediumSize * mediumCount + small * smallCount);
  if (smallCount > 0 && delta > 0) small += Math.min(delta / smallCount, o.maxSmallSize - small);
  else if (smallCount > 0 && delta < 0) small += Math.max(delta / smallCount, o.minSmallSize - small);
  small = smallCount > 0 ? small : 0;

  let large = (space - (smallCount + mediumCount / 2) * small) / (largeCount + mediumCount / 2);
  let medium = (large + small) / 2;

  // Give the medium slides' flex to the large ones so they get closer to their target.
  if (mediumCount > 0 && large !== o.targetLargeSize) {
    const adjustment = (o.targetLargeSize - large) * largeCount;
    const distribute = Math.min(Math.abs(adjustment), medium * MEDIUM_FLEX * mediumCount);
    const way = adjustment > 0 ? 1 : -1;
    medium -= way * distribute / mediumCount;
    large += way * distribute / largeCount;
  }
  return { priority, smallSize: small, smallCount, mediumSize: medium, mediumCount, largeSize: large, largeCount };
}

/** The combination of counts whose large size lands closest to its target; ties go to the one tried first. */
function findArrangement(o: ArrangementOptions): Arrangement | null {
  let lowest: Arrangement | null = null;
  let priority = 1;
  for (const largeCount of o.largeCounts) {
    for (const mediumCount of o.mediumCounts) {
      for (const smallCount of o.smallCounts) {
        const candidate = fit(priority, o, smallCount, mediumCount, largeCount);
        if (lowest === null || cost(candidate, o.targetLargeSize) < cost(lowest, o.targetLargeSize)) {
          lowest = candidate;
          if (cost(lowest, o.targetLargeSize) === 0) return lowest;
        }
        priority++;
      }
    }
  }
  return lowest;
}

// ── Keyline lists ───────────────────────────────────────────────

/** Sizes in order along the strip, an anchor at each end, as keylines aligned to the start or the centre. */
function keylinesFrom(a: Arrangement, containerSize: number, gap: number, leadAnchor: number, centered: boolean): Keyline[] {
  const sizes: number[] = [leadAnchor];
  const push = (size: number, count: number): void => {
    for (let i = 0; i < count; i++) sizes.push(size);
  };
  if (centered) {
    push(a.smallSize, Math.floor(a.smallCount / 2));
    push(a.mediumSize, Math.floor(a.mediumCount / 2));
    push(a.largeSize, a.largeCount);
    push(a.mediumSize, Math.ceil(a.mediumCount / 2));
    push(a.smallSize, Math.ceil(a.smallCount / 2));
  } else {
    push(a.largeSize, a.largeCount);
    push(a.mediumSize, a.mediumCount);
    push(a.smallSize, a.smallCount);
  }
  sizes.push(ANCHOR_SIZE);
  const last = sizes.length - 1;

  // The focal keylines are the run of largest sizes between the anchors.
  let firstFocal = -1;
  let itemSize = 0;
  for (let i = 1; i < last; i++) {
    if (sizes[i]! > itemSize) {
      firstFocal = i;
      itemSize = sizes[i]!;
    }
  }
  if (firstFocal < 0) return [];
  let lastFocal = firstFocal;
  while (lastFocal < last - 1 && sizes[lastFocal + 1] === itemSize) lastFocal++;

  // The first focal keyline is the pivot: flush with the start, or placed so the focal run is centred.
  let pivot = itemSize / 2;
  if (centered) {
    const focal = lastFocal - firstFocal;
    const split = gap === 0 || focal % 2 === 0 ? 0 : gap / 2;
    pivot = containerSize / 2 - (itemSize / 2) * focal - split - Math.floor(focal / 2) * gap;
  }

  const list: Keyline[] = new Array<Keyline>(sizes.length);
  const keyline = (i: number, offset: number, unadjustedOffset: number): void => {
    list[i] = { size: sizes[i]!, offset, unadjustedOffset, isFocal: i >= firstFocal && i <= lastFocal, isAnchor: i === 0 || i === last };
  };
  keyline(firstFocal, pivot, pivot);
  let offset = pivot - itemSize / 2 - gap;
  let unadjusted = offset;
  for (let i = firstFocal - 1; i >= 0; i--) {
    keyline(i, offset - sizes[i]! / 2, unadjusted - itemSize / 2);
    offset -= sizes[i]! + gap;
    unadjusted -= itemSize + gap;
  }
  offset = pivot + itemSize / 2 + gap;
  unadjusted = offset;
  for (let i = firstFocal + 1; i <= last; i++) {
    keyline(i, offset + sizes[i]! / 2, unadjusted + itemSize / 2);
    offset += sizes[i]! + gap;
    unadjusted += itemSize + gap;
  }
  return list;
}

function countsDown(from: number, to: number): number[] {
  const counts: number[] = [];
  for (let n = from; n >= to; n--) counts.push(n);
  return counts;
}

/**
 * Multi-browse: at least one large, one medium and one small slide; a small
 * one aims for a third of a large one within its range and the medium one
 * sits halfway. More large slides appear as the container grows.
 */
function multiBrowse(containerSize: number, preferredSize: number, gap: number, count: number, rules: KeylineRules): Keyline[] {
  if (preferredSize <= 0) return [];
  const targetLarge = Math.min(preferredSize, containerSize);
  const targetSmall = Math.min(Math.max(targetLarge / 3, rules.minSmallSize), rules.maxSmallSize);
  const targetMedium = (targetLarge + targetSmall) / 2;
  const smallCounts = containerSize < rules.minSmallSize * 2 ? [0] : [1];
  const mediumCounts = [1, 0];

  const minLargeSpace = containerSize - targetMedium - rules.maxSmallSize * smallCounts[0]!;
  const options: ArrangementOptions = {
    availableSpace: containerSize,
    gap,
    targetSmallSize: targetSmall,
    minSmallSize: rules.minSmallSize,
    maxSmallSize: rules.maxSmallSize,
    smallCounts,
    targetMediumSize: targetMedium,
    mediumCounts,
    targetLargeSize: targetLarge,
    largeCounts: countsDown(Math.ceil(containerSize / targetLarge), Math.max(1, Math.floor(minLargeSpace / targetLarge))),
  };
  let arrangement = findArrangement(options);

  // Fewer slides than slots: drop small then medium slots, keeping one medium.
  if (arrangement && slotCount(arrangement) > count) {
    let surplus = slotCount(arrangement) - count;
    let smallCount = arrangement.smallCount;
    let mediumCount = arrangement.mediumCount;
    while (surplus > 0) {
      if (smallCount > 0) smallCount -= 1;
      else if (mediumCount > 1) mediumCount -= 1;
      surplus -= 1;
    }
    arrangement = findArrangement({ ...options, smallCounts: [smallCount], mediumCounts: [mediumCount] });
  }
  return arrangement ? keylinesFrom(arrangement, containerSize, gap, ANCHOR_SIZE, false) : [];
}

/** Hero: one large slide and one small one; the centred layout places the large one between two small ones. */
function hero(containerSize: number, gap: number, count: number, centered: boolean, rules: KeylineRules): Keyline[] {
  const center = centered && count >= 3;
  let smallCount = count <= 1 ? 0 : center ? 2 : 1;
  const targetSmall = Math.min(Math.max(containerSize / 3, rules.minSmallSize), rules.maxSmallSize);
  // Not enough room for the small slides plus a large one at least a quarter bigger: go full width.
  if (containerSize < rules.minSmallSize * smallCount + rules.minSmallSize * 1.25) smallCount = 0;
  const arrangement = findArrangement({
    availableSpace: containerSize,
    gap,
    targetSmallSize: targetSmall,
    minSmallSize: rules.minSmallSize,
    maxSmallSize: rules.maxSmallSize,
    smallCounts: [smallCount],
    targetMediumSize: 0,
    mediumCounts: [0],
    targetLargeSize: containerSize,
    largeCounts: [1],
  });
  if (!arrangement) return [];
  return keylinesFrom(arrangement, containerSize, gap, ANCHOR_SIZE, center && count >= slotCount(arrangement));
}

/** One size for every slide, under prefers-reduced-motion: nothing grows or shrinks on its way. */
function capped(containerSize: number, itemSize: number, gap: number): Keyline[] {
  if (itemSize <= 0) return [];
  const large = Math.min(itemSize, containerSize);
  const largeCount = Math.max(1, Math.floor((containerSize + gap) / (large + gap)));
  const remaining = Math.max(0, containerSize - largeCount * (large + gap));
  let medium = Math.max(remaining * 1.5, ANCHOR_SIZE);
  if (medium > large * MEDIUM_LARGE_THRESHOLD) medium = Math.max(remaining * 1.2, ANCHOR_SIZE);
  return keylinesFrom(
    { priority: 0, smallSize: 0, smallCount: 0, mediumSize: medium, mediumCount: remaining > 0 ? 1 : 0, largeSize: large, largeCount },
    containerSize,
    gap,
    Math.max(Math.min(ANCHOR_SIZE, itemSize), medium * 0.5),
    false,
  );
}

// ── Layout ──────────────────────────────────────────────────────

/**
 * The keylines of a variant for a container, or null when there is nothing to
 * lay out. `preferredSize` is the width a large slide aims for in multi-browse;
 * a hero's large slide takes what its small ones leave.
 */
export function createKeylineLayout(
  variant: KeylineVariant,
  containerSize: number,
  preferredSize: number,
  gap: number,
  count: number,
  rules: KeylineRules,
  reducedMotion: boolean,
): KeylineLayout | null {
  if (!(containerSize > 0)) return null;
  const isHero = variant !== "multi";
  const keylines = reducedMotion
    ? capped(containerSize, isHero ? containerSize : preferredSize, gap)
    : isHero ? hero(containerSize, gap, count, variant === "hero-center", rules)
      : multiBrowse(containerSize, preferredSize, gap, count, rules);
  const focal = keylines.find((k: Keyline): boolean => k.isFocal);
  if (!focal || !(focal.size > 0)) return null;

  const itemSize = focal.size;
  let minSize = itemSize;
  let maxSize = itemSize;
  for (const k of keylines) {
    if (k.size < minSize) minSize = k.size;
    if (k.size > maxSize) maxSize = k.size;
  }
  // Between the outermost keylines, which are outside the container. Past one
  // that is not, the slides drift on at a share of their pitch, and their
  // slivers show until they have left.
  const first = keylines[0]!;
  const last = keylines[keylines.length - 1]!;
  const drift = (room: number, by: number): number => by > 0 ? Math.max(0, room) * by : 0;
  return {
    keylines,
    itemSize,
    pitch: itemSize + gap,
    lead: -Math.round(focal.unadjustedOffset - itemSize / 2),
    minSize,
    maxSize,
    from: first.unadjustedOffset - drift(first.offset + first.size / 2, first.size),
    to: last.unadjustedOffset + drift(containerSize - last.offset + last.size / 2, last.size),
  };
}

/**
 * Where slide `index` is drawn when the strip is at `position`, written into
 * `out`. Called for every mounted slide on every frame: it finds the two
 * keylines around the slide and interpolates in place, allocating nothing.
 */
export function placeInto(layout: KeylineLayout, index: number, position: number, out: Placed): void {
  const { keylines } = layout;
  const center = index * layout.pitch + layout.itemSize / 2 - (position + layout.lead);
  // The last keyline before the centre, or the first of the list.
  let beforeIndex = 0;
  for (let i = keylines.length - 1; i >= 0; i--) {
    if (keylines[i]!.unadjustedOffset < center) {
      beforeIndex = i;
      break;
    }
  }
  // The first keyline at or after the centre, or the last of the list.
  let afterIndex = keylines.length - 1;
  for (let i = 0; i < keylines.length; i++) {
    if (keylines[i]!.unadjustedOffset >= center) {
      afterIndex = i;
      break;
    }
  }
  const before = keylines[beforeIndex]!;
  const after = keylines[afterIndex]!;
  if (before === after) {
    // Past the outermost keylines: keep drifting with the strip.
    out.size = before.size;
    out.center = before.offset + (center - before.unadjustedOffset) / before.size;
    return;
  }
  const progress = (center - before.unadjustedOffset) / (after.unadjustedOffset - before.unadjustedOffset);
  out.size = before.size + (after.size - before.size) * progress;
  out.center = before.offset + (after.offset - before.offset) * progress;
}
