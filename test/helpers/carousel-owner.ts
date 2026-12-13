import { createCarouselHandler } from "../../src/plugins/carousel/handler";
import type { CarouselEngine, CarouselEngineOwner } from "../../src/plugins/carousel/handler";
import type { LogicalScrollConfig } from "../../src/core/logical";

/**
 * The carousel's engine for a strip with nothing to land on: every position is
 * a stop, so it follows the hand and the wheel and stays where they leave it.
 * For tests of the wrap itself, which need a handler and no carousel.
 */
export function createLooseHandler(config: LogicalScrollConfig): CarouselEngine {
  const owner: CarouselEngineOwner = {
    stops: {
      nearest: (position) => position,
      before: (position) => position,
      next: (stop, way) => stop + way,
      ahead: (position, way, travel) => position + Math.sign(way) * Math.max(1, travel),
    },
    snap: false,
    crossWheel: false,
    single: () => false,
    onTarget() {},
    onHold() {},
    onDrag() {},
  };
  return createCarouselHandler(config, owner);
}
