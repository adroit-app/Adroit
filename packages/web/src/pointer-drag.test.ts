import { describe, expect, it } from "vitest";
import { began } from "./pointer-drag.ts";

describe("began", () => {
  it("leaves a press that hardly moved a click", () => {
    expect(began({ x: 10, y: 10 }, { x: 13, y: 12 })).toBe(false);
  });

  it("takes a press moved a few pixels away for a drag", () => {
    expect(began({ x: 10, y: 10 }, { x: 15, y: 10 })).toBe(true);
    expect(began({ x: 10, y: 10 }, { x: 10, y: 4 })).toBe(true);
  });
});
