// Which of the window's sides are shown. On a narrow screen each side covers
// the content, so the window shows one at a time.

export const NARROW_QUERY = "(max-width: 760px), (max-height: 500px) and (pointer: coarse)";

export type Side = "sidebar" | "details";
export type Shown = Record<Side, boolean>;

/** `shown` with `side` shown as `on` says, or turned over without it. */
export function toggled(shown: Shown, side: Side, on: boolean | undefined, narrow: boolean): Shown {
  const next = { ...shown, [side]: on ?? !shown[side] };
  if (narrow && next[side]) next[side === "sidebar" ? "details" : "sidebar"] = false;
  return next;
}

/** `shown` as a screen that has just become narrow shows it. */
export function onNarrow(_shown: Shown): Shown {
  return { sidebar: false, details: false };
}
