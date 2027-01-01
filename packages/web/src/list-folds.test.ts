import { expect, it } from "vitest";
import { keepOpened, keptOpened } from "./list-folds.ts";

function storage(text?: string) {
  let kept = text ?? null;
  return {
    getItem: () => kept,
    setItem: (_: string, value: string) => {
      kept = value;
    },
  };
}

it("has no session opened before the user opens one", () => {
  expect(keptOpened(storage(), "work")).toEqual(new Set());
});

it("keeps the sessions opened in each environment apart", () => {
  const kept = storage();
  keepOpened(kept, "work", new Set(["k7f3", "m2pq"]));
  keepOpened(kept, "home", new Set(["k7f3"]));
  expect(keptOpened(kept, "work")).toEqual(new Set(["k7f3", "m2pq"]));
  expect(keptOpened(kept, "home")).toEqual(new Set(["k7f3"]));
  keepOpened(kept, "work", new Set());
  expect(keptOpened(kept, "work")).toEqual(new Set());
  expect(keptOpened(kept, "home")).toEqual(new Set(["k7f3"]));
});

it("has no session opened where what is kept is unreadable", () => {
  expect(keptOpened(storage("{"), "work")).toEqual(new Set());
  expect(keptOpened(storage('["k7f3"]'), "work")).toEqual(new Set());
  expect(keptOpened(storage('{"work": "k7f3"}'), "work")).toEqual(new Set());
  expect(keptOpened(storage('{"work": ["k7f3", 3]}'), "work")).toEqual(new Set(["k7f3"]));
});
