// Swiping a row of the tree to the left by touch, which shows what can be done
// to it beside it. Nothing is done until one of those is tapped.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";

/** A touch is not told from a tap until it has moved this far. */
const SLOP = 8;

/** The share of the actions to uncover, or to cover again, for letting go to finish it. */
const ENOUGH = 1 / 3;

/** Which way a touch that moved by `x`, `y` goes, once it can be told. */
export function heading(x: number, y: number): "across" | "along" | undefined {
  if (Math.hypot(x, y) < SLOP) return undefined;
  return Math.abs(x) > Math.abs(y) ? "across" : "along";
}

/** How much of actions `width` wide shows, `from` of it at first, after a move by `x`. */
export function revealed(from: number, x: number, width: number): number {
  return Math.max(0, Math.min(width, from - x));
}

/** Whether actions let go with `shows` of their `width` in sight, `from` of it at first, stay open. */
export function staysOpen(from: number, shows: number, width: number): boolean {
  return shows >= width * (from > 0 ? 1 - ENOUGH : ENOUGH);
}

export interface SwipeAction {
  label: string;
  icon?: IconName;
  /** Whether it ends or takes something away. */
  danger?: boolean;
  /** Does it, asked for at `x`, `y` in the window. */
  run(x: number, y: number): void;
}

export interface SwipedRows {
  /** What swiping `row` offers; none leaves it in place. */
  actions(row: HTMLElement): readonly SwipeAction[];
  /** A selector finding `row` in the tree, also once its rows are drawn afresh. */
  place(row: HTMLElement): string;
}

interface Swiped {
  row: HTMLElement;
  place: string;
  panel: HTMLElement;
  width: number;
}

export function bindRowSwipe(tree: HTMLElement, rows: SwipedRows, signal?: AbortSignal): void {
  let open: Swiped | undefined;
  let touch:
    | { x: number; y: number; row: HTMLElement; from: number; shows: number; across: boolean }
    | undefined;

  const show = ({ row, panel }: Swiped, shows: number, following: boolean) => {
    for (const part of [row, panel]) {
      part.classList.toggle("following", following);
      part.style.setProperty("--swiped", `${shows}px`);
    }
  };
  const attach = (row: HTMLElement): Swiped | undefined => {
    const actions = rows.actions(row);
    if (actions.length === 0) return undefined;
    const panel = element(
      "div",
      { className: "row-swipe", role: "group", ariaLabel: "Actions" },
      ...actions.map((action) => {
        const button = element(
          "button",
          { type: "button", className: `row-swipe-action${action.danger ? " danger" : ""}` },
          ...(action.icon ? [icon(action.icon, 16)] : []),
          element("span", {}, action.label),
        );
        button.addEventListener("click", () => {
          const at = button.getBoundingClientRect();
          close();
          action.run(at.left, at.bottom);
        });
        return button;
      }),
    );
    row.classList.add("swiped");
    row.after(panel);
    panel.style.top = `${row.offsetTop}px`;
    panel.style.height = `${row.offsetHeight}px`;
    return { row, place: rows.place(row), panel, width: panel.offsetWidth };
  };
  const close = () => {
    const closing = open;
    if (!closing) return;
    open = undefined;
    redrawn.disconnect();
    show(closing, 0, false);
    const { row, panel } = closing;
    panel.inert = true;
    const gone = () => {
      panel.remove();
      if (open?.row !== row) row.classList.remove("swiped", "following");
    };
    const moving = panel.getAnimations();
    if (moving.length === 0) gone();
    else void Promise.allSettled(moving.map((one) => one.finished)).then(gone);
  };
  // The tree replaces its rows whenever its work changes, the swiped one among them.
  const redrawn = new MutationObserver(() => {
    if (!open || (open.row.isConnected && open.panel.isConnected)) return;
    open.panel.remove();
    const now = tree.querySelector<HTMLElement>(open.place);
    open = now ? attach(now) : undefined;
    if (open) show(open, open.width, true);
    else redrawn.disconnect();
  });

  tree.addEventListener(
    "touchstart",
    (event) => {
      touch = undefined;
      const target = event.target instanceof Element ? event.target : undefined;
      if (open?.panel.contains(target ?? null)) return;
      const row = target?.closest<HTMLElement>("[data-kind]") ?? undefined;
      if (open && open.row !== row) close();
      const point = event.touches.item(0);
      if (!row || !point || event.touches.length !== 1) return;
      const from = open?.width ?? 0;
      touch = { x: point.clientX, y: point.clientY, row, from, shows: from, across: false };
    },
    { capture: true, passive: true, ...(signal ? { signal } : {}) },
  );
  tree.addEventListener(
    "touchmove",
    (event) => {
      const point = event.touches.item(0);
      if (!touch || !point) return;
      if (event.touches.length !== 1) {
        touch = undefined;
        close();
        return;
      }
      const x = point.clientX - touch.x;
      if (!touch.across) {
        const way = heading(x, point.clientY - touch.y);
        if (way === undefined) return;
        if (way === "across" && !open && x < 0 && touch.row.isConnected) {
          open = attach(touch.row);
          if (open) redrawn.observe(tree, { childList: true, subtree: true });
        }
        if (way === "along" || !open) {
          touch = undefined;
          close();
          return;
        }
        touch.across = true;
      }
      if (event.cancelable) event.preventDefault();
      if (!open) return;
      touch.shows = revealed(touch.from, x, open.width);
      show(open, touch.shows, true);
    },
    { capture: true, passive: false, ...(signal ? { signal } : {}) },
  );
  const letGo = (event: TouchEvent) => {
    const { across, from, shows } = touch ?? {};
    touch = undefined;
    if (!across || !open || from === undefined || shows === undefined) return;
    // The click a touch ends with would open the row it swiped.
    if (event.cancelable) event.preventDefault();
    if (event.type === "touchend" && staysOpen(from, shows, open.width))
      show(open, open.width, false);
    else close();
  };
  for (const end of ["touchend", "touchcancel"] as const)
    tree.addEventListener(end, letGo, {
      capture: true,
      passive: false,
      ...(signal ? { signal } : {}),
    });
  // A tap on a row beside the actions puts them away instead of opening it.
  tree.addEventListener(
    "click",
    (event) => {
      if (!open || (event.target instanceof Node && open.panel.contains(event.target))) return;
      close();
      if (!(event.target instanceof Element && event.target.closest("[data-key]"))) return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true, ...(signal ? { signal } : {}) },
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof Node && tree.contains(event.target))) close();
    },
    { capture: true, ...(signal ? { signal } : {}) },
  );
}
