// Turning from one tab to the next by swiping what is shown sideways, on a phone.

import { heading } from "./row-swipe.ts";

const FAR = 60;

/** A touch this near the window's edge is the system's, going back or forward. */
const EDGE = 24;

/** A finger resting longer before it moves selects text. */
const REST_MS = 350;

/** Where a swipe by `x`, `y` leads: 1 to the next tab, -1 to the one before, 0 nowhere. */
export function sideStep(x: number, y: number): 1 | -1 | 0 {
  if (Math.abs(x) < FAR || Math.abs(x) < Math.abs(y) * 2) return 0;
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
  let touch: { x: number; y: number; at: number; across: boolean; step: 1 | -1 | 0 } | undefined;
  const options = { capture: true, passive: false, ...(signal ? { signal } : {}) };
  surface.addEventListener(
    "touchstart",
    (event) => {
      touch = undefined;
      const point = event.touches.item(0);
      if (!narrow.matches || !point || event.touches.length !== 1) return;
      if (point.clientX < EDGE || point.clientX > innerWidth - EDGE) return;
      const path = event.composedPath();
      if (path.slice(0, path.indexOf(surface)).some(takesSideways)) return;
      touch = { x: point.clientX, y: point.clientY, at: event.timeStamp, across: false, step: 0 };
    },
    options,
  );
  surface.addEventListener(
    "touchmove",
    (event) => {
      const point = event.touches.item(0);
      if (!touch || !point) return;
      if (event.touches.length !== 1) {
        touch = undefined;
        return;
      }
      const x = point.clientX - touch.x;
      const y = point.clientY - touch.y;
      if (!touch.across) {
        const way = heading(x, y);
        if (way === undefined) return;
        if (way === "along" || event.timeStamp - touch.at > REST_MS) {
          touch = undefined;
          return;
        }
        touch.across = true;
      }
      if (event.cancelable) event.preventDefault();
      touch.step = sideStep(x, y);
    },
    options,
  );
  surface.addEventListener(
    "touchend",
    (event) => {
      const { across, step } = touch ?? {};
      touch = undefined;
      if (!across) return;
      if (event.cancelable) event.preventDefault();
      if (step) turn(step);
    },
    options,
  );
  surface.addEventListener(
    "touchcancel",
    () => {
      touch = undefined;
    },
    options,
  );
}
