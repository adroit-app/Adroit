import { describe, expect, it } from "vitest";
import { tabArrows, tabPage, wheelAcross } from "./tab-scroll.ts";

describe("tabArrows", () => {
  it("shows neither arrow when every tab fits", () => {
    expect(tabArrows({ scrollLeft: 0, scrollWidth: 400, clientWidth: 400 })).toEqual({
      back: false,
      forward: false,
    });
  });

  it("shows only the forward arrow at the start of an overflowing row", () => {
    expect(tabArrows({ scrollLeft: 0, scrollWidth: 900, clientWidth: 400 })).toEqual({
      back: false,
      forward: true,
    });
  });

  it("shows both arrows in the middle of an overflowing row", () => {
    expect(tabArrows({ scrollLeft: 250, scrollWidth: 900, clientWidth: 400 })).toEqual({
      back: true,
      forward: true,
    });
  });

  it("shows only the back arrow at the end of an overflowing row", () => {
    expect(tabArrows({ scrollLeft: 500, scrollWidth: 900, clientWidth: 400 })).toEqual({
      back: true,
      forward: false,
    });
  });

  it("takes a fraction of a pixel left at either end as the end itself", () => {
    expect(tabArrows({ scrollLeft: 0.5, scrollWidth: 900, clientWidth: 400 }).back).toBe(false);
    expect(tabArrows({ scrollLeft: 499.5, scrollWidth: 900, clientWidth: 400 }).forward).toBe(
      false,
    );
    expect(tabArrows({ scrollLeft: 0, scrollWidth: 400.6, clientWidth: 400 }).forward).toBe(false);
  });
});

describe("tabPage", () => {
  it("scrolls by most of what is shown, so the tab at the edge stays in sight", () => {
    expect(tabPage(400)).toBe(320);
  });

  it("scrolls at least a tab's width in a very narrow row", () => {
    expect(tabPage(40)).toBe(80);
  });
});

describe("wheelAcross", () => {
  it("turns an upright mouse wheel into a sideways scroll", () => {
    expect(wheelAcross({ deltaX: 0, deltaY: 120 })).toBe(120);
    expect(wheelAcross({ deltaX: 0, deltaY: -40 })).toBe(-40);
  });

  it("leaves a sideways swipe to the row's own scrolling", () => {
    expect(wheelAcross({ deltaX: 30, deltaY: 4 })).toBeUndefined();
  });

  it("does nothing for a wheel that does not move", () => {
    expect(wheelAcross({ deltaX: 0, deltaY: 0 })).toBeUndefined();
  });
});
