import { describe, expect, it } from "vitest";
import { sideStep } from "./side-swipe.ts";

describe("the tab a sideways swipe leads to", () => {
  it("is the next to the left and the one before to the right, as pages turn", () => {
    expect(sideStep(-90, 10)).toBe(1);
    expect(sideStep(90, -10)).toBe(-1);
  });

  it("is none for a swipe too short or too slanted to be meant", () => {
    expect(sideStep(-50, 0)).toBe(0);
    expect(sideStep(-90, 60)).toBe(0);
  });
});
