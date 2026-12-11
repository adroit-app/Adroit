import { describe, expect, it } from "vitest";
import { type Locks, Notifier } from "./notifier.ts";

class Kept {
  readonly #items = new Map<string, string>();
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
}

// One lock, granted to each asker in turn as the one before lets it go.
function oneLock() {
  const waiting: Array<() => void> = [];
  let held = false;
  const locks: Locks = {
    request(_name, granted) {
      return new Promise((done) => {
        const grant = () => {
          held = true;
          void granted().finally(() => done(undefined));
        };
        if (held) waiting.push(grant);
        else grant();
      });
    },
  };
  return locks;
}

const settled = () => new Promise((done) => setTimeout(done, 0));

describe("which window of the page tells the user", () => {
  it("is the one that holds the lock, and no other", async () => {
    const kept = new Kept();
    const locks = oneLock();
    const first = new Notifier(kept, locks);
    const second = new Notifier(kept, locks);
    await settled();
    expect(first.mayTell).toBe(true);
    expect(second.mayTell).toBe(false);
  });

  it("is the one window there is, where there are no locks", () => {
    expect(new Notifier(new Kept(), undefined).mayTell).toBe(true);
  });

  it("tells nothing while any window of the page is focused", async () => {
    const kept = new Kept();
    const locks = oneLock();
    const telling = new Notifier(kept, locks);
    const other = new Notifier(kept, locks);
    await settled();
    other.focused();
    expect(telling.mayTell).toBe(false);
    other.blurred();
    expect(telling.mayTell).toBe(true);
  });

  it("keeps the focus of the window that took it when another lets go late", async () => {
    const kept = new Kept();
    const locks = oneLock();
    const telling = new Notifier(kept, locks);
    const one = new Notifier(kept, locks);
    const other = new Notifier(kept, locks);
    await settled();
    one.focused();
    other.focused();
    one.blurred();
    expect(telling.mayTell).toBe(false);
  });
});

describe("the windows that watch different machines", () => {
  it("each tell of their own machine", async () => {
    const kept = new Kept();
    const locks = oneLockEach();
    const one = new Notifier(kept, locks, "machine-a");
    const other = new Notifier(kept, locks, "machine-b");
    await settled();
    expect(one.mayTell).toBe(true);
    expect(other.mayTell).toBe(true);
  });
});

function oneLockEach(): Locks {
  const held = new Set<string>();
  return {
    request(name, granted) {
      if (held.has(name)) return new Promise(() => {});
      held.add(name);
      return granted();
    },
  };
}
