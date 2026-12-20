// What a page kept under the name Adroit had while it was built beside the
// one it replaces: its device's key among it, without which it pairs again.

const BUILT_AS = "adroit-next.";

export type Kept = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

/** Moves what is kept under the earlier name to this one, over nothing kept there already. */
export function takeKept(storage: Kept): void {
  const keys = Array.from({ length: storage.length }, (_, at) => storage.key(at) ?? "");
  for (const key of keys) {
    if (!key.startsWith(BUILT_AS)) continue;
    const name = `adroit.${key.slice(BUILT_AS.length)}`;
    const value = storage.getItem(key);
    // Removed first: a full storage holds no second copy of it.
    storage.removeItem(key);
    if (value !== null && storage.getItem(name) === null) storage.setItem(name, value);
  }
}
