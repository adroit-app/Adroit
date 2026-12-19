import { expect, it } from "vitest";
import { keepHidden, keptHidden } from "./hidden-parts.ts";

function storage(text?: string) {
  let kept = text ?? null;
  return {
    getItem: () => kept,
    setItem: (_: string, value: string) => {
      kept = value;
    },
  };
}

it("hides nothing before anything was hidden", () => {
  expect(keptHidden(storage())).toEqual(new Set());
});

it("keeps what was hidden, and what was shown again", () => {
  const kept = storage();
  keepHidden(kept, new Set(["files", "worktrees"]));
  expect(keptHidden(kept)).toEqual(new Set(["files", "worktrees"]));
  keepHidden(kept, new Set());
  expect(keptHidden(kept)).toEqual(new Set());
});

it("leaves out what is no part of the tree, and what cannot be read", () => {
  expect(keptHidden(storage('["files", "gone"]'))).toEqual(new Set(["files"]));
  expect(keptHidden(storage("{"))).toEqual(new Set());
  expect(keptHidden(storage("null"))).toEqual(new Set());
});
