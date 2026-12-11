// Which of the window's sides are shown. On a narrow screen each side covers
// the content, so the window shows one at a time.

export type Side = "sidebar" | "details";
export type Shown = Record<Side, boolean>;

/** `shown` with `side` shown as `on` says, or turned over without it. */
export function toggled(shown: Shown, side: Side, on: boolean | undefined, narrow: boolean): Shown {
  const next = { ...shown, [side]: on ?? !shown[side] };
  if (narrow && next[side]) next[side === "sidebar" ? "details" : "sidebar"] = false;
  return next;
}

/** `shown` as a screen that has just become narrow shows it. */
export function onNarrow(shown: Shown): Shown {
  return shown.sidebar && shown.details ? { ...shown, details: false } : shown;
}
