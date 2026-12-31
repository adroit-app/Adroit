import { expect, it } from "vitest";
import { keepView, keptView } from "./tree-view.ts";

function storage(text?: string) {
  let kept = text ?? null;
  return {
    getItem: () => kept,
    setItem: (_: string, value: string) => {
      kept = value;
    },
  };
}

it("shows the tree before a view was chosen", () => {
  expect(keptView(storage())).toBe("tree");
});

it("keeps the view chosen, and the tree chosen again", () => {
  const kept = storage();
  keepView(kept, "list");
  expect(keptView(kept)).toBe("list");
  keepView(kept, "tree");
  expect(keptView(kept)).toBe("tree");
});

it("shows the tree when what is kept is no view", () => {
  expect(keptView(storage("table"))).toBe("tree");
  expect(keptView(storage(""))).toBe("tree");
});
