// How much of an allowance is used, as Adroit's gauges say it: what is left,
// what is used and when it starts again, read at the moment it is drawn.

import { OTHER_LIMITS } from "./panel.ts";
import type { Added, Gauge, GaugesView } from "./work.ts";

/** How a gauge's bar is coloured: by how it stands, or as the context is. */
export type Severity = "normal" | "warning" | "critical" | "context";

/** A gauge as it is drawn. */
export interface GaugeShown {
  label: string;
  left: string;
  /** How much of the bar is filled, from 0 to 100. */
  used: number;
  note: string;
  severity: Severity;
}

const SEVERITY = { ok: "normal", warn: "warning", fail: "critical" } as const;

/** `gauge` as it is drawn at `now`, in milliseconds since the Unix epoch. */
export function shownGauge(gauge: Gauge, now: number): GaugeShown {
  const severity = gauge.tone === undefined ? "normal" : SEVERITY[gauge.tone];
  if (gauge.resets_at !== undefined && gauge.resets_at <= now)
    return { label: gauge.label, left: "100% left", used: 0, note: "reset", severity: "normal" };
  const percent = Math.max(0, Math.round(gauge.percent));
  const note = [`${percent}% used`];
  if (gauge.note !== undefined) note.push(gauge.note);
  if (gauge.resets_at !== undefined) note.push(`resets ${until(gauge.resets_at - now)}`);
  return {
    label: gauge.label,
    left: `${Math.max(0, 100 - percent)}% left`,
    used: Math.min(100, percent),
    note: note.join(" · "),
    severity,
  };
}

/** How full the conversation's context is; none while its size is unknown. */
export function contextGauge(
  context: { used: number; size: number } | null,
): GaugeShown | undefined {
  if (context === null || context.size <= 0) return undefined;
  const percent = Math.min(100, Math.round((context.used / context.size) * 100));
  return {
    label: "Context",
    left: `${100 - percent}% left`,
    used: percent,
    note: `${percent}% used · ${tokenCount(context.used)} / ${tokenCount(context.size)} tokens`,
    severity: "context",
  };
}

/** The gauges of `gauges` with the ids `ids`, in that order. */
export function picked(gauges: readonly Gauge[], ids: readonly string[]): Gauge[] {
  return ids.flatMap((id) => gauges.filter((gauge) => gauge.id === id));
}

/** `ms` milliseconds ahead, in the two largest whole units. */
export function until(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const [hours, minute] = [Math.floor(minutes / 60), minutes % 60];
  const [days, hour] = [Math.floor(hours / 24), hours % 24];
  if (days === 0) {
    if (hours === 0) return minute === 0 ? "in under a minute" : `in ${minute} min`;
    return minute === 0 ? `in ${hours} h` : `in ${hours} h ${minute} min`;
  }
  const said = days === 1 ? "1 day" : `${days} days`;
  return hour === 0 ? `in ${said}` : `in ${said} ${hour} h`;
}

/**
 * `n` tokens in thousands or millions, to three significant figures at most:
 * the sizes differ too widely for every digit to be read.
 */
export function tokenCount(n: number): string {
  const scaled = (unit: number, suffix: string) => {
    const value = n / unit;
    const shown = value < 100 ? value.toFixed(1) : value.toFixed(0);
    return `${shown.replace(/\.0$/, "")}${suffix}`;
  };
  if (n < 1_000) return String(n);
  // 999,999 rounds to a thousand thousands, which reads better as 1M.
  if (n < 999_500) return scaled(1e3, "k");
  return scaled(1e6, "M");
}

/** The gauges an extension adds about an account, of what `added` holds. */
export function accountGauges(added: readonly Added[]): GaugesView | undefined {
  for (const { contributions } of added)
    for (const it of contributions)
      if (it.kind === "details" && it.view.as === "gauges") return it.view;
  return undefined;
}

/**
 * The gauges named by `shows` as they are at `now`: how full the session's
 * context is on a line of its own, over its account's limits of the session
 * and of the week, over the others; with the page of the account's usage while they are shown.
 */
export function sessionGauges(
  context: { used: number; size: number } | null,
  account: GaugesView | undefined,
  now: number,
  shows: readonly string[],
): { lines: GaugeShown[][]; link?: string } {
  const full = shows.includes("context") ? contextGauge(context) : undefined;
  const named = ["session", "week"];
  const all = account?.gauges ?? [];
  const main = picked(
    all,
    named.filter((id) => shows.includes(id)),
  );
  const others = shows.includes(OTHER_LIMITS)
    ? all.filter((one) => one.id === undefined || !named.includes(one.id))
    : [];
  const lines = [full === undefined ? [] : [full], main.map((one) => shownGauge(one, now))];
  for (let at = 0; at < others.length; at += 2)
    lines.push(others.slice(at, at + 2).map((one) => shownGauge(one, now)));
  return main.length + others.length > 0 && account?.link !== undefined
    ? { lines, link: account.link }
    : { lines };
}
