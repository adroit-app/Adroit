import { describe, expect, it } from "vitest";
import { onNarrow, toggled } from "./sides.ts";

describe("toggled", () => {
  it("shows or puts away the one side asked about on a wide screen", () => {
    expect(toggled({ sidebar: true, details: false }, "details", true, false)).toEqual({
      sidebar: true,
      details: true,
    });
    expect(toggled({ sidebar: true, details: true }, "sidebar", undefined, false)).toEqual({
      sidebar: false,
      details: true,
    });
  });

  it("puts the other side away on a narrow screen, where each covers the content", () => {
    expect(toggled({ sidebar: true, details: false }, "details", true, true)).toEqual({
      sidebar: false,
      details: true,
    });
    expect(toggled({ sidebar: false, details: true }, "details", false, true)).toEqual({
      sidebar: false,
      details: false,
    });
  });
});

describe("onNarrow", () => {
  it("keeps one side of two when the screen becomes narrow: the tree", () => {
    expect(onNarrow({ sidebar: true, details: true })).toEqual({ sidebar: true, details: false });
    expect(onNarrow({ sidebar: false, details: true })).toEqual({ sidebar: false, details: true });
  });
});
