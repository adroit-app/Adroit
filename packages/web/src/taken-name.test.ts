import { expect, it } from "vitest";
import { type Kept, takeKept } from "./taken-name.ts";

function storage(
  entries: Record<string, string>,
  holds = Number.POSITIVE_INFINITY,
): Kept & { entries(): Record<string, string> } {
  const kept = new Map(Object.entries(entries));
  return {
    get length() {
      return kept.size;
    },
    key: (at) => [...kept.keys()][at] ?? null,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => {
      const held = [...kept].reduce((size, [name, text]) => size + name.length + text.length, 0);
      if (held + key.length + value.length > holds) throw new Error("QuotaExceededError");
      kept.set(key, value);
    },
    removeItem: (key) => void kept.delete(key),
    entries: () => Object.fromEntries(kept),
  };
}

it("moves everything kept under the earlier name, and nothing else", () => {
  const kept = storage({
    "adroit-next.device": "key",
    "adroit-next.machines": "[]",
    "adroit.theme": "dark",
    other: "theirs",
  });

  takeKept(kept);

  expect(kept.entries()).toEqual({
    "adroit.device": "key",
    "adroit.machines": "[]",
    "adroit.theme": "dark",
    other: "theirs",
  });
});

it("leaves what is kept under this name already", () => {
  const kept = storage({ "adroit-next.device": "earlier", "adroit.device": "now" });

  takeKept(kept);

  expect(kept.entries()).toEqual({ "adroit.device": "now" });
});

it("moves what fills the storage", () => {
  const kept = storage({ "adroit-next.prompt-drafts": "a long draft" }, 40);

  takeKept(kept);

  expect(kept.entries()).toEqual({ "adroit.prompt-drafts": "a long draft" });
});
