// Two fingers on what is read size it, in place of the browser zooming the page.

export interface Scales {
  min: number;
  max: number;
}

/** The sizes the conversation's text can be drawn at. */
export const CHAT_SCALES: Scales = { min: 0.8, max: 2.4 };

/** Every size is a whole number of these, so that fingers held still change nothing. */
const STEPS = 20;

const CHAT = "adroit.chat-scale";

/** The size `from` becomes with the fingers `factor` times as far apart as they began. */
export function pinched(from: number, factor: number, { min, max }: Scales): number {
  return Math.min(max, Math.max(min, Math.round(from * factor * STEPS) / STEPS));
}

export function keptChatScale(keep: Pick<Storage, "getItem">): number | undefined {
  const kept = Number(keep.getItem(CHAT));
  return kept >= CHAT_SCALES.min && kept <= CHAT_SCALES.max ? kept : undefined;
}

export function keepChatScale(keep: Pick<Storage, "setItem">, scale: number): void {
  keep.setItem(CHAT, String(scale));
}

export interface Pinching {
  /** The fingers are `factor` times as far apart as they began, about `x`, `y` in the window. */
  to(factor: number, x: number, y: number): void;
  end?(): void;
}

/** Asks `start` what a pinch on `surface` sizes; with nothing, the browser has it. */
export function bindPinch(
  surface: HTMLElement,
  start: (event: TouchEvent) => Pinching | undefined,
): void {
  let pinching: (Pinching & { apart: number }) | undefined;
  const options = { capture: true, passive: false };
  const fingers = ({ touches }: TouchEvent) => {
    const [a, b] = [touches.item(0), touches.item(1)];
    if (!a || !b || touches.length !== 2) return undefined;
    return {
      apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    };
  };
  const over = () => {
    pinching?.end?.();
    pinching = undefined;
  };
  surface.addEventListener(
    "touchstart",
    (event) => {
      over();
      const at = fingers(event);
      const begun = at && start(event);
      if (!begun) return;
      pinching = { ...begun, apart: Math.max(1, at.apart) };
      if (event.cancelable) event.preventDefault();
    },
    options,
  );
  surface.addEventListener(
    "touchmove",
    (event) => {
      const at = pinching && fingers(event);
      if (!pinching || !at) return;
      if (event.cancelable) event.preventDefault();
      pinching.to(at.apart / pinching.apart, at.x, at.y);
    },
    options,
  );
  for (const end of ["touchend", "touchcancel"]) surface.addEventListener(end, over, options);
  // Safari zooms by gestures of its own, beside the touches.
  surface.addEventListener(
    "gesturestart",
    (event) => {
      if (pinching) event.preventDefault();
    },
    options,
  );
}
