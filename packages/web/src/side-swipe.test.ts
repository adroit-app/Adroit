import { describe, expect, it } from "vitest";
import { sideStep } from "./side-swipe.ts";

describe("the tab a sideways swipe leads to", () => {
  it("is the next to the left and the one before to the right, as pages turn", () => {
    expect(sideStep(-90, 10, 400)).toBe(1);
    expect(sideStep(90, -10, 400)).toBe(-1);
  });

  it("is none for a swipe too short or too slanted to be meant", () => {
    expect(sideStep(-50, 0, 400)).toBe(0);
    expect(sideStep(-90, 60, 400)).toBe(0);
  });

  it("follows a short flick, which is quick", () => {
    expect(sideStep(-40, 5, 80)).toBe(1);
    expect(sideStep(40, 5, 80)).toBe(-1);
    expect(sideStep(-15, 0, 20)).toBe(0);
    expect(sideStep(-40, 30, 80)).toBe(0);
  });

  it("allows for the arc a thumb moves in", () => {
    expect(sideStep(-150, 90, 200)).toBe(1);
  });
});
