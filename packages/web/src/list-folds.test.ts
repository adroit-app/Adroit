import { expect, it } from "vitest";
import { keepFolds, keptFolds } from "./list-folds.ts";

function storage(text?: string) {
  let kept = text ?? null;
  return {
    getItem: () => kept,
    setItem: (_: string, value: string) => {
      kept = value;
    },
  };
}

it("hides the children of no parent before any was folded", () => {
  expect(keptFolds(storage(), "work")).toEqual(new Set());
});

it("keeps the parents folded in each environment apart", () => {
  const kept = storage();
  keepFolds(kept, "work", new Set(["k7f3", "m2pq"]));
  keepFolds(kept, "home", new Set(["k7f3"]));
  expect(keptFolds(kept, "work")).toEqual(new Set(["k7f3", "m2pq"]));
  expect(keptFolds(kept, "home")).toEqual(new Set(["k7f3"]));
  keepFolds(kept, "work", new Set());
  expect(keptFolds(kept, "work")).toEqual(new Set());
  expect(keptFolds(kept, "home")).toEqual(new Set(["k7f3"]));
});

it("hides nothing when what is kept is unreadable", () => {
  expect(keptFolds(storage("{"), "work")).toEqual(new Set());
  expect(keptFolds(storage('["k7f3"]'), "work")).toEqual(new Set());
  expect(keptFolds(storage('{"work": "k7f3"}'), "work")).toEqual(new Set());
  expect(keptFolds(storage('{"work": ["k7f3", 3]}'), "work")).toEqual(new Set(["k7f3"]));
});
