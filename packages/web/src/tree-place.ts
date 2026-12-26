// The row of the tree the keys go back to, kept near where it was as rows leave.

let place: HTMLElement | undefined;

/** Has the keys go back to `row` once they left the tree, or lost their row in it. */
export function keepPlace(row: HTMLElement | undefined): void {
  place = row;
}

export function placeKept(): HTMLElement | undefined {
  return place?.isConnected ? place : undefined;
}

/** The first of `keys` from `key` on that `stays`, or else the last ahead of it. */
export function nearest(
  keys: readonly string[],
  key: string,
  stays: (key: string) => boolean,
): string | undefined {
  const at = keys.indexOf(key);
  if (at < 0) return undefined;
  return keys.slice(at).find(stays) ?? keys.slice(0, at).findLast(stays);
}
