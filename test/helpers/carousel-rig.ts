/**
 * A real carousel on frames, a clock and events the test runs: what the hand,
 * the wheel and the API do to the strip, as a person would see it.
 *
 * The fixture owns `HTMLElement.prototype` geometry, `requestAnimationFrame`,
 * `cancelAnimationFrame`, `performance.now`, `ResizeObserver` and, for
 * reduced motion, `window.matchMedia`, which are one per process: its tests
 * are serial.
 */

import { capturePrototypeGeometry } from "./geometry";
import { createVList } from "../../src/core/create";
import { carousel } from "../../src/plugins/carousel/plugin";
import type { CarouselMethods, CarouselPluginConfig } from "../../src/plugins/carousel/plugin";
import type { PluginContext } from "../../src/core/types";

export interface CarouselRigItem { id: number }

export interface CarouselRigSetup {
  /** Vertical when false. Default: horizontal. */
  isX?: boolean;
  template?: (item: CarouselRigItem) => string | HTMLElement;
  /** The person asks for reduced motion. */
  reduced?: boolean;
  /** The container's width and height. Default: 400. */
  container?: number;
  /** A slide's own width and height. Default: 100. */
  size?: number;
  /** From one stop to the next, when a layout sets it: `travelled` folds by ten of them. */
  pitch?: number;
}

/** A carousel of ten slides, 100 by 100, in a container of 400 by 400, unless the setup says otherwise. */
export function makeCarousel(options: CarouselPluginConfig, setup: CarouselRigSetup = {}) {
  const isX = setup.isX ?? true;
  const geometry = capturePrototypeGeometry();
  let container = setup.container ?? 400;
  const size = setup.size ?? 100;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => container });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => container });
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  const frames = new Map<number, FrameRequestCallback>();
  let handle = 0;
  let time = performance.now();
  const nowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { configurable: true, value: () => time });
  globalThis.requestAnimationFrame = (fn) => { frames.set(++handle, fn); return handle; };
  globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };
  // The list's own observer, so a test can tell it of a new size.
  const savedObserver = globalThis.ResizeObserver;
  let observer: ResizeObserverCallback | null = null;
  let observed: Element | null = null;
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { observer = callback; }
    observe(target: Element): void { observed = target; }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  const matchMedia = window.matchMedia;
  if (setup.reduced) window.matchMedia = ((query: string) => ({ matches: query.includes("reduce") })) as typeof window.matchMedia;

  const host = document.createElement("div");
  document.body.append(host);
  let ctx!: PluginContext<CarouselRigItem>;
  const list = createVList({
    container: host,
    orientation: isX ? "horizontal" : "vertical",
    items: Array.from({ length: 10 }, (_, id) => ({ id })),
    item: { height: size, width: size, template: setup.template ?? ((item: CarouselRigItem) => String(item.id)) },
  }, [carousel(options), { name: "inspect", setup(value: PluginContext<CarouselRigItem>) { ctx = value; } }]) as ReturnType<typeof createVList<CarouselRigItem>> & CarouselMethods;

  const changes: number[] = [];
  list.on("carousel:change" as "scroll", ((e: { index: number }) => { changes.push(e.index); }) as never);
  /** The clock of the events, in ms. */
  let stamp = 1000;
  const start = list.getScrollPosition();
  /** Ten slides: as long as the container each when one fills it, else their own size. */
  const lap = 10 * (setup.pitch ?? (options.variant === "full" ? container + (options.gap ?? 0) : size + (options.gap ?? 0)));

  const step = (count = 1): void => {
    for (let i = 0; i < count; i++) {
      time += 16;
      const waiting = [...frames.values()];
      frames.clear();
      for (const fn of waiting) fn(time);
    }
  };
  const fire = <E extends Event>(target: EventTarget, event: E, at = stamp): E => {
    Object.defineProperty(event, "timeStamp", { value: at });
    target.dispatchEvent(event);
    return event;
  };
  const slide = (): HTMLElement => host.querySelector<HTMLElement>("[data-index]")!;
  const pointer = (type: string, along: number, across = 0, init: PointerEventInit = {}, target: EventTarget = type === "pointerdown" ? slide() : document.body): PointerEvent =>
    fire(target, new PointerEvent(type, {
      pointerId: 1, isPrimary: true, bubbles: true, cancelable: true, pointerType: "mouse",
      button: 0, buttons: type === "pointerup" ? 0 : 1,
      clientX: isX ? along : across, clientY: isX ? across : along, ...init,
    }));

  return {
    host, list, changes,
    get ctx() { return ctx; },
    viewport: (): HTMLElement => ctx.dom.viewport,
    root: (): HTMLElement => ctx.dom.root,
    slide,
    /** The slides drawn in the container, in order: which item, where it starts and how long it is. */
    shown(): { id: number; start: number; size: number }[] {
      const out: { id: number; start: number; size: number }[] = [];
      for (const el of host.querySelectorAll<HTMLElement>("[data-index]")) {
        if (el.style.display === "none") continue;
        const offset = /translate[XY]\((-?[\d.]+)px\)/.exec(el.style.transform);
        const length = parseFloat(el.style[isX ? "width" : "height"]);
        if (!offset || !(length > 0)) continue;
        // Drawn from the render origin, which the viewport shows from the position on.
        const state = ctx.getState();
        const begin = parseFloat(offset[1]!) - (state.scrollPosition - state.baseOffset);
        if (begin + length > 0 && begin < container) out.push({ id: Number(el.textContent), start: Math.round(begin), size: Math.round(length) });
      }
      return out.sort((x, y) => x.start - y.start);
    },
    /** The container takes a new size, and the list hears of it. */
    resize(to: number): void {
      container = to;
      observer?.([{ target: observed!, contentRect: { width: to, height: to } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    },
    /**
     * How far the strip is from where it started. The position is folded back
     * by whole laps as it goes: so is this, into a lap around the start.
     */
    travelled(): number {
      const from = -lap / 4;
      return ((((list.getScrollPosition() - start - from) % lap) + lap) % lap) + from;
    },
    index: (): number => list.getCarouselState().index,
    moving: (): boolean => frames.size > 0,
    step,
    /** Runs frames until the strip is at rest. Returns how many it took. */
    rest(): number { let ran = 0; while (frames.size > 0 && ran < 2000) { step(); ran++; } return ran; },
    /** Lets time pass on the events' clock. */
    wait(ms: number): void { stamp += ms; },
    pointer,
    /**
     * A drag along the axis by `distance` towards the start of the screen, in
     * `steps` moves `every` ms apart, held `hold` ms before it is let go.
     */
    drag(distance: number, { steps = 5, every = 16, hold = 0, init = {} as PointerEventInit, lift = true } = {}): void {
      let along = 300;
      pointer("pointerdown", along, 0, init);
      for (let i = 0; i < steps; i++) {
        stamp += every;
        along -= distance / steps;
        pointer("pointermove", along, 0, init);
      }
      stamp += hold;
      if (lift) pointer("pointerup", along, 0, init);
    },
    wheel(init: WheelEventInit): WheelEvent {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
      // The test DOM's wheel event does not take the modifier from its init.
      if (init.ctrlKey) Object.defineProperty(event, "ctrlKey", { value: true });
      return fire(ctx.dom.viewport, event);
    },
    click(target: EventTarget = slide()): MouseEvent {
      return fire(target, new MouseEvent("click", { bubbles: true, cancelable: true }));
    },
    destroy(): void {
      list.destroy();
      host.remove();
      frames.clear();
      globalThis.requestAnimationFrame = raf;
      globalThis.cancelAnimationFrame = caf;
      if (nowDescriptor) Object.defineProperty(performance, "now", nowDescriptor);
      else Reflect.deleteProperty(performance, "now");
      window.matchMedia = matchMedia;
      globalThis.ResizeObserver = savedObserver;
      geometry.restore();
      geometry.assertRestored();
    },
  };
}
