import { describe, expect, it } from "vitest";
import { pinched } from "./pinch.ts";

const SCALES = { min: 0.8, max: 2.4 };

describe("the size a pinch leads to", () => {
  it("grows and shrinks as the fingers part and close, from the size it began at", () => {
    expect(pinched(1.2, 1.5, SCALES)).toBe(1.8);
    expect(pinched(1.2, 0.75, SCALES)).toBe(0.9);
  });

  it("holds still while the fingers barely move", () => {
    expect(pinched(1.2, 1.01, SCALES)).toBe(1.2);
  });

  it("stays readable at either end", () => {
    expect(pinched(1.2, 10, SCALES)).toBe(2.4);
    expect(pinched(1.2, 0.1, SCALES)).toBe(0.8);
  });
});
