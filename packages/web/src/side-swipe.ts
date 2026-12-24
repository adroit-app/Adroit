// Turning from one tab to the next by swiping what is shown sideways, on a phone.

import { heading } from "./row-swipe.ts";

const FAR = 60;

/** A quick flick is meant from this far on, at this many pixels a millisecond. */
const FLICK = { far: 24, speed: 0.3 };

/** A touch that went this far up or down without going further sideways scrolls. */
const SCROLLS = 32;

/** A touch this near the window's edge is the system's, going back or forward. */
const EDGE = 24;

/** A finger resting longer before it moves selects text. */
const REST_MS = 350;

/** Where a swipe by `x`, `y` in `ms` leads: 1 to the next tab, -1 to the one before, 0 nowhere. */
export function sideStep(x: number, y: number, ms: number): 1 | -1 | 0 {
  const far = Math.abs(x);
  if (far <= Math.abs(y) * 1.5) return 0;
  if (far < FAR && (far < FLICK.far || far < ms * FLICK.speed)) return 0;
  return x < 0 ? 1 : -1;
}

/** Whether a sideways touch of `node` does something of its own. */
function takesSideways(node: EventTarget): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (
    node.isContentEditable ||
    node.matches("input, textarea, select, dialog, adroit-image-viewer")
  )
    return true;
  if (node.scrollWidth <= node.clientWidth + 1) return false;
  // Of what is in the Chat, only what is wide by nature scrolls sideways (see `bindPhoneChatPan`).
  const root = node.getRootNode();
  if (
    root instanceof ShadowRoot &&
    root.host.localName === "adroit-chat" &&
    !node.matches("pre, code, table")
  )
    return false;
  return ["auto", "scroll"].includes(getComputedStyle(node).overflowX);
}

/** Tells `turn` of each sideways swipe of `surface` while the window is `narrow`. */
export function bindSideSwipe(
  surface: HTMLElement,
  narrow: Pick<MediaQueryList, "matches">,
  turn: (step: 1 | -1) => void,
  signal?: AbortSignal,
): void {
  let touch:
    | { x: number; y: number; at: number; moved: boolean; across: boolean; step: 1 | -1 | 0 }
    | undefined;
  const options = { capture: true, passive: false, ...(signal ? { signal } : {}) };
  const move = (event: TouchEvent) => {
    const point = event.touches.item(0);
    if (!touch || !point) return;
    if (event.touches.length !== 1) {
      touch = undefined;
      return;
    }
    const x = point.clientX - touch.x;
    const y = point.clientY - touch.y;
    const ms = event.timeStamp - touch.at;
    if (!touch.across) {
      const way = heading(x, y);
      if (way === undefined) return;
      const rested = !touch.moved && ms > REST_MS;
      touch.moved = true;
      if (rested || (way === "along" && Math.abs(y) >= SCROLLS)) {
        touch = undefined;
        return;
      }
      // A thumb moves in an arc, so a swipe can set off up or down.
      if (way === "along") return;
      touch.across = true;
    }
    if (event.cancelable) event.preventDefault();
    touch.step = sideStep(x, y, ms);
  };
  const end = (event: TouchEvent) => {
    const { across, step } = touch ?? {};
    touch = undefined;
    if (!across) return;
    if (event.cancelable) event.preventDefault();
    if (step) turn(step);
  };
  const cancel = () => {
    touch = undefined;
  };
  const follow = (target: EventTarget, options: AddEventListenerOptions) => {
    target.addEventListener("touchmove", move as EventListener, options);
    target.addEventListener("touchend", end as EventListener, options);
    target.addEventListener("touchcancel", cancel, options);
  };
  let held = new AbortController();
  signal?.addEventListener("abort", () => held.abort(), { once: true });
  surface.addEventListener(
    "touchstart",
    (event) => {
      touch = undefined;
      held.abort();
      const point = event.touches.item(0);
      if (!narrow.matches || !point || event.touches.length !== 1) return;
      if (point.clientX < EDGE || point.clientX > innerWidth - EDGE) return;
      const path = event.composedPath();
      if (path.slice(0, path.indexOf(surface)).some(takesSideways)) return;
      touch = {
        x: point.clientX,
        y: point.clientY,
        at: event.timeStamp,
        moved: false,
        across: false,
        step: 0,
      };
      // A touch stays with what it began on, whose events no longer reach the
      // surface once an answer being written has replaced it.
      held = new AbortController();
      if (path[0]) follow(path[0], { capture: true, passive: false, signal: held.signal });
    },
    options,
  );
  follow(surface, options);
}
