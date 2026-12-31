import { describe, expect, it } from "vitest";
import { nearest, sameAcross } from "./tree-place.ts";

describe("the row nearest to one that left", () => {
  const near = (key: string, ...stay: string[]) =>
    nearest(["a", "b", "c", "d"], key, (one) => stay.includes(one));

  it("is the row itself while it stays", () => {
    expect(near("b", "a", "b", "c")).toBe("b");
  });
  it("is the next that stays, past those that left with it", () => {
    expect(near("b", "a", "d")).toBe("d");
  });
  it("is the one ahead of it when none below stays", () => {
    expect(near("d", "a", "b")).toBe("b");
  });
  it("is none for a row never listed, or once every row left", () => {
    expect(near("x", "a")).toBeUndefined();
    expect(near("b")).toBeUndefined();
  });
});

describe("the session the keys stay on across the tree and the list", () => {
  const parents = new Map([
    ["child", "parent"],
    ["grandchild", "child"],
    ["loop-a", "loop-b"],
    ["loop-b", "loop-a"],
  ]);
  const across = (session: string | undefined, ...drawn: string[]) =>
    sameAcross(
      session,
      (one) => drawn.includes(one),
      (one) => parents.get(one),
    );

  it("is the session itself while it is drawn", () => {
    expect(across("child", "parent", "child")).toBe("child");
  });
  it("is the nearest parent drawn when the session is folded away under it", () => {
    expect(across("grandchild", "parent")).toBe("parent");
  });
  it("is none without a session, or when none of its family is drawn", () => {
    expect(across(undefined, "parent")).toBeUndefined();
    expect(across("child")).toBeUndefined();
    expect(across("loop-a", "other")).toBeUndefined();
  });
});
