/** Pointer facts in felis's InputJson format; the host owns mouse-mode encoding. */
export interface PointerFacts {
  clientX: number;
  clientY: number;
  button: number;
  buttons: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  pointerType: string;
}
export interface PointerGeometry {
  left: number;
  top: number;
  rows: number;
  cols: number;
  cellWidth: number;
  cellHeight: number;
}
export type MouseButton =
  | "left"
  | "middle"
  | "right"
  | "button8"
  | "button9"
  | "wheel_up"
  | "wheel_down"
  | "wheel_left"
  | "wheel_right";
type MouseAction = "press" | "release" | "drag" | "motion";
const BUTTONS: readonly MouseButton[] = ["left", "middle", "right", "button8", "button9"];

export function pointerInput(
  event: PointerFacts,
  geometry: PointerGeometry,
  action: MouseAction,
  active: boolean,
  wheel?: MouseButton,
) {
  if (
    !active ||
    event.pointerType === "touch" ||
    (action !== "release" && (event.shiftKey || event.metaKey))
  )
    return;
  if (
    ![
      event.clientX,
      event.clientY,
      geometry.left,
      geometry.top,
      geometry.cellWidth,
      geometry.cellHeight,
      geometry.rows,
      geometry.cols,
    ].every(Number.isFinite) ||
    geometry.cellWidth <= 0 ||
    geometry.cellHeight <= 0 ||
    geometry.rows < 1 ||
    geometry.cols < 1
  )
    return;
  const button =
    wheel ??
    (action === "motion"
      ? null
      : action === "drag"
        ? event.buttons & 1
          ? "left"
          : event.buttons & 4
            ? "middle"
            : event.buttons & 2
              ? "right"
              : event.buttons & 8
                ? "button8"
                : event.buttons & 16
                  ? "button9"
                  : undefined
        : BUTTONS[event.button]);
  if (button === undefined) return;
  const x = Math.max(
    0,
    Math.min(geometry.cols * geometry.cellWidth - 1, event.clientX - geometry.left),
  );
  const y = Math.max(
    0,
    Math.min(geometry.rows * geometry.cellHeight - 1, event.clientY - geometry.top),
  );
  return {
    type: "mouse" as const,
    event: {
      button,
      action,
      mods: (event.shiftKey ? 1 : 0) | (event.altKey ? 2 : 0) | (event.ctrlKey ? 4 : 0),
      x: Math.min(65535, Math.floor(x / geometry.cellWidth) + 1),
      y: Math.min(65535, Math.floor(y / geometry.cellHeight) + 1),
      px: Math.min(65535, Math.floor(x) + 1),
      py: Math.min(65535, Math.floor(y) + 1),
    },
  };
}

/** Precise trackpads accumulate instead of producing a report for every pixel. */
export class PointerWheel {
  #x = 0;
  #y = 0;
  buttons(event: { deltaX: number; deltaY: number; deltaMode: number }): MouseButton[] {
    if (![event.deltaX, event.deltaY].every(Number.isFinite)) return [];
    const factor = event.deltaMode === 1 ? 1 : event.deltaMode === 2 ? 24 : 1 / 40;
    const x = this.#x + Math.max(-32, Math.min(32, event.deltaX * factor));
    const y = this.#y + Math.max(-32, Math.min(32, event.deltaY * factor));
    this.#x = x - Math.trunc(x);
    this.#y = y - Math.trunc(y);
    const horizontal = Array<MouseButton>(Math.min(32, Math.abs(Math.trunc(x)))).fill(
      x > 0 ? "wheel_right" : "wheel_left",
    );
    const vertical = Array<MouseButton>(
      Math.min(32 - horizontal.length, Math.abs(Math.trunc(y))),
    ).fill(y > 0 ? "wheel_down" : "wheel_up");
    return [...horizontal, ...vertical];
  }
}

/** Pointer Events carry intermediate chord presses and releases in `buttons`. */
export function buttonChanges(
  before: number,
  after: number,
): Array<{ action: "press" | "release"; button: number }> {
  const masks = [1, 4, 2, 8, 16];
  const changes: Array<{ action: "press" | "release"; button: number }> = [];
  for (const action of ["release", "press"] as const)
    masks.forEach((mask, button) => {
      if (
        action === "release"
          ? (before & mask) !== 0 && (after & mask) === 0
          : (before & mask) === 0 && (after & mask) !== 0
      )
        changes.push({ action, button });
    });
  return changes;
}
