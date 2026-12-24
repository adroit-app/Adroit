import { afterEach, describe, expect, it, vi } from "vitest";
import { bindSideSwipe, sideStep } from "./side-swipe.ts";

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

describe("a swipe under way", () => {
  afterEach(() => vi.unstubAllGlobals());

  function swiped(during: (owner: AbortController) => void): number[] {
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("innerWidth", 390);
    const [surface, under] = [new EventTarget(), new EventTarget()];
    const owner = new AbortController();
    const turns: number[] = [];
    bindSideSwipe(
      surface as HTMLElement,
      { matches: true },
      (step) => turns.push(step),
      owner.signal,
    );
    const touch = (on: EventTarget, type: string, x?: number) => {
      const points = x === undefined ? [] : [{ clientX: x, clientY: 300 }];
      const event = Object.assign(new Event(type, { cancelable: true }), {
        touches: { length: points.length, item: (at: number) => points[at] ?? null },
        composedPath: () => [under, surface],
      });
      on.dispatchEvent(event);
    };
    touch(surface, "touchstart", 290);
    touch(under, "touchmove", 150);
    during(owner);
    touch(under, "touchend");
    return turns;
  }

  it("is followed on what it began on, though that has left the surface", () => {
    expect(swiped(() => {})).toEqual([1]);
  });

  it("turns nothing once what it was bound for has ended", () => {
    expect(swiped((owner) => owner.abort())).toEqual([]);
  });
});
