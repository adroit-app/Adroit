// What the window showed lately, which the picker offers first.

import type { DeviceStorage } from "./device.ts";

const KEY = "adroit.visits";
const KEPT = 200;

function stored(storage: DeviceStorage): string[] {
  try {
    const kept: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
}

const first = (key: string, others: readonly string[]) =>
  [key, ...others.filter((one) => one !== key)].slice(0, KEPT);

/** The resources a window showed, by their keys; a new window goes on from every window's. */
export class Visits {
  readonly #storage: DeviceStorage;
  #latest: readonly string[];

  constructor(storage: DeviceStorage) {
    this.#storage = storage;
    this.#latest = stored(storage);
  }

  get latest(): readonly string[] {
    return this.#latest;
  }

  add(key: string): void {
    if (this.#latest[0] === key) return;
    this.#latest = first(key, this.#latest);
    this.#storage.setItem(KEY, JSON.stringify(first(key, stored(this.#storage))));
  }
}
