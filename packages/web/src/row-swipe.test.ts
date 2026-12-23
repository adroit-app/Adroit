import { describe, expect, it } from "vitest";
import { heading, revealed, staysOpen } from "./row-swipe.ts";

describe("where a touch on a row is heading", () => {
  it("is not known until it has moved enough to tell from a tap", () => {
    expect(heading(-5, 2)).toBeUndefined();
  });

  it("is sideways only when it moves more across than along the list", () => {
    expect(heading(-12, 5)).toBe("across");
    expect(heading(12, 5)).toBe("across");
    expect(heading(-9, 12)).toBe("along");
    expect(heading(-10, 10)).toBe("along");
  });
});

describe("how much of a row's actions a swipe shows", () => {
  it("follows the finger to the left, and back", () => {
    expect(revealed(0, -40, 136)).toBe(40);
    expect(revealed(136, 30, 136)).toBe(106);
  });

  it("goes no further than the actions, nor past the row's own place", () => {
    expect(revealed(0, -400, 136)).toBe(136);
    expect(revealed(0, 50, 136)).toBe(0);
  });
});

describe("a swipe let go", () => {
  it("opens the actions once a third of them shows, and springs back before", () => {
    expect(staysOpen(0, 50, 136)).toBe(true);
    expect(staysOpen(0, 40, 136)).toBe(false);
  });

  it("closes open actions once a third of them is covered", () => {
    expect(staysOpen(136, 86, 136)).toBe(false);
    expect(staysOpen(136, 96, 136)).toBe(true);
  });
});
