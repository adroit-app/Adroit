import { describe, expect, it } from "vitest";
import { nearest } from "./tree-place.ts";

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
