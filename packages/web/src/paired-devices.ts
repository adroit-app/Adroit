// What the list of paired devices says of each, so that one no longer used
// can be told from those that are, and keeping that true while it is shown.

import type { Peer } from "./settings-pairing.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The device asking first, then those linked now, then by when each last was; one never seen last. */
export function byUse(peers: readonly Peer[]): Peer[] {
  const rank = (peer: Peer) => (peer.yours ? 0 : peer.linked ? 1 : 2);
  return [...peers].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.linked_ms ?? -1) - (a.linked_ms ?? -1) ||
      (b.paired_ms ?? -1) - (a.paired_ms ?? -1),
  );
}

/** When `peer` was last linked and when it paired. */
export function usedWhen(peer: Peer, now: number): string {
  const used = peer.linked
    ? "Linked now"
    : peer.linked_ms !== undefined
      ? `Last linked ${ago(peer.linked_ms, now)}`
      : peer.paired_ms !== undefined
        ? "Never linked since it paired"
        : "Not known when it last linked";
  return peer.paired_ms === undefined ? used : `${used} · Paired ${day(peer.paired_ms)}`;
}

/**
 * Keeps what `read` answers drawn, starting with `first`, reading again
 * `every` so many milliseconds for as long as it is `shown`. An answer that
 * `tells` the same as the one drawn is left alone, so nothing under the
 * user's hand is replaced. Returns what reads again at once.
 */
export function keepDrawn<T>(
  first: T,
  every: number,
  {
    read,
    tells,
    draw,
    shown,
  }: {
    read: () => Promise<T>;
    tells: (answer: T) => string;
    draw: (answer: T) => void;
    shown: () => boolean;
  },
): () => void {
  let asked = 0;
  let drawn: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const put = (answer: T) => {
    const told = tells(answer);
    if (told !== drawn) draw(answer);
    drawn = told;
    timer = setTimeout(() => {
      if (shown()) void again();
    }, every);
  };
  const again = async () => {
    clearTimeout(timer);
    asked += 1;
    const at = asked;
    const answer = await read();
    // One asked later knows better.
    if (at === asked) put(answer);
  };
  put(first);
  return () => void again();
}

/** How long before `now` `at` was, and the day once that is more than a few days. */
function ago(at: number, now: number): string {
  const past = Math.max(0, now - at);
  if (past < MINUTE) return "just now";
  if (past < HOUR) return counted(Math.floor(past / MINUTE), "minute");
  if (past < DAY) return counted(Math.floor(past / HOUR), "hour");
  const days = Math.floor(past / DAY);
  return days < 7 ? counted(days, "day") : `on ${day(at)}`;
}

function counted(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

function day(at: number): string {
  return new Date(at).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });
}
