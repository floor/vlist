/**
 * vlist — Carousel features
 *
 * A feature is an optional capability of `carousel()`: a function exported
 * beside the plugin and passed in its `features` list, so a bundle only holds
 * the ones it imports. The plugin hands each feature its host at setup, and
 * the feature puts in place what it brings.
 */

import type { VListItem } from "../../types";
import type { PluginContext } from "../../core/types";
import type { EngineState } from "../../core/state";
import type { CarouselPluginConfig } from "./plugin";

/** A layout a feature gives the strip, in place of the plugin's own. */
export interface CarouselLayout {
  /** From one stop to the next (px). Zero: the slides keep the sizes the list gives them. */
  pitch: number;
  /** How far along the strip the slides on screen come from, when that is further than the container (px). */
  reach: number;
  /** One slide fills most of the strip: a throw goes one stop, however fast. */
  single: boolean;
  /**
   * Places the mounted slides for a position.
   * @param position - Where the strip is (px)
   * @param shift - What the content is translated by (px)
   * @param focal - Virtual index of the slide at the start
   */
  paint?(position: number, shift: number, focal: number): void;
}

/** What `carousel()` shows a feature of itself. One host per list. */
export interface CarouselHost<T extends VListItem = VListItem> {
  readonly ctx: PluginContext<T>;
  readonly state: EngineState;
  readonly config: CarouselPluginConfig;
  readonly variant: string;
  /** Between two slides (px). */
  readonly gap: number;
  /** The width of a peek for a container, from the `peek` option (px). */
  peek(containerSize: number): number;
  /** Keeps the active descendant on the focused slide while it is on screen. */
  focus(element: HTMLElement, offset: number, size: number, shift: number): void;
  /** Set by a feature: the layout for a container, or null for the plugin's own. */
  layout?: (containerSize: number) => CarouselLayout | null;
}

/** An optional capability of `carousel()`, passed in its `features` list. */
export type CarouselFeature = <T extends VListItem>(host: CarouselHost<T>) => void;
