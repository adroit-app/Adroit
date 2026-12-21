import { machineOf } from "./environments.ts";

export interface SessionMove {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Tells a session that moved between environments of a machine from one that ended.
 * Each environment's list arrives on its own stream, so the session can leave one
 * list before or after it joins the other.
 */
export class SessionMoves {
  readonly #left = new Map<string, string>();

  /** What `place` listing `now` instead of `before` says moved, given what the others list. */
  listed(
    place: string,
    before: readonly string[],
    now: readonly string[],
    others: ReadonlyMap<string, readonly string[]>,
  ): SessionMove[] {
    const moves: SessionMove[] = [];
    const listing = new Set(now);
    const listed = new Set(before);
    for (const id of before) {
      if (listing.has(id)) continue;
      const to = [...others].find(
        ([other, ids]) =>
          other !== place && machineOf(other) === machineOf(place) && ids.includes(id),
      )?.[0];
      if (to === undefined) this.#left.set(id, place);
      else moves.push({ id, from: place, to });
    }
    for (const id of now) {
      if (listed.has(id)) continue;
      const from = this.#left.get(id);
      if (from === undefined) continue;
      this.#left.delete(id);
      if (from !== place && machineOf(from) === machineOf(place))
        moves.push({ id, from, to: place });
    }
    return moves;
  }
}

/**
 * Where each shown session went that moved while no list of this page saw it go:
 * the environment it was shown in lists it no more and another of its machine
 * does. An environment whose list has not come yet is left out of `lists`.
 */
export function movedAway(
  shown: readonly { readonly machine: string; readonly id: string }[],
  lists: ReadonlyMap<string, readonly string[]>,
): SessionMove[] {
  const moves = new Map<string, SessionMove>();
  for (const { machine: from, id } of shown) {
    if (lists.get(from)?.includes(id) !== false) continue;
    const to = [...lists].find(
      ([other, ids]) => other !== from && machineOf(other) === machineOf(from) && ids.includes(id),
    )?.[0];
    if (to !== undefined) moves.set(`${from}\n${id}`, { id, from, to });
  }
  return [...moves.values()];
}
