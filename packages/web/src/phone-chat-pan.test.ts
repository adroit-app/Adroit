import { afterEach, expect, it, vi } from "vitest";
import { bindPhoneChatPan } from "./phone-chat-pan.ts";

class Surface extends EventTarget {
  inChat = true;
  tagName = "DIV";
  scrollWidth = 300;
  clientWidth = 300;
  overflowX = "auto";
  closest() {
    return this.inChat ? this : null;
  }
}
function fixture(narrow = true) {
  vi.stubGlobal("Element", Surface);
  vi.stubGlobal("getComputedStyle", (surface: Surface) => ({ overflowX: surface.overflowX }));
  const surface = new Surface();
  const path: Surface[] = [];
  bindPhoneChatPan(surface as unknown as HTMLElement, { matches: narrow });
  return {
    surface,
    path,
    touch(type: string, ...points: [number, number][]) {
      const event = new Event(type, { cancelable: true });
      Object.defineProperty(event, "touches", {
        value: {
          length: points.length,
          item: (at: number) =>
            points[at] && { clientX: points[at]?.[0], clientY: points[at]?.[1] },
        },
      });
      Object.defineProperty(event, "composedPath", {
        value: () => [...path, surface],
      });
      surface.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}
afterEach(() => vi.unstubAllGlobals());

it("rejects a sideways drag even when it starts with a small vertical wobble", () => {
  const { touch } = fixture();
  expect(touch("touchstart", [250, 300])).toBe(false);
  expect(touch("touchmove", [249, 304])).toBe(false);
  expect(touch("touchmove", [220, 304])).toBe(true);
  expect(touch("touchmove", [100, 304])).toBe(true);
});

it("leaves vertical scrolling, taps and two-finger zoom to the browser", () => {
  const { touch } = fixture();
  expect(touch("touchstart", [195, 500])).toBe(false);
  expect(touch("touchmove", [196, 450])).toBe(false);
  expect(touch("touchend")).toBe(false);
  expect(touch("touchstart", [155, 300], [235, 300])).toBe(false);
  expect(touch("touchmove", [100, 300], [290, 300])).toBe(false);
  expect(touch("touchend")).toBe(false);
  expect(touch("touchstart", [200, 300])).toBe(false);
  expect(touch("touchmove", [201, 301])).toBe(false);
  expect(touch("touchend")).toBe(false);
});

it("does not intercept desktop gestures or gestures outside Chat", () => {
  const wide = fixture(false);
  wide.touch("touchstart", [250, 300]);
  expect(wide.touch("touchmove", [100, 300])).toBe(false);
  const phone = fixture();
  phone.surface.inChat = false;
  phone.touch("touchstart", [250, 300]);
  expect(phone.touch("touchmove", [100, 300])).toBe(false);
});

it("leaves overflowing code and table scrollers in the composed path to the browser", () => {
  for (const tagName of ["PRE", "CODE", "TABLE"]) {
    const phone = fixture();
    const scroller = new Surface();
    scroller.tagName = tagName;
    scroller.scrollWidth = 1200;
    phone.path.push(scroller);
    phone.touch("touchstart", [250, 300]);
    expect(phone.touch("touchmove", [100, 300])).toBe(false);
  }
});

it("still blocks a wide transcript or input and code that cannot scroll", () => {
  for (const [tagName, width, overflowX] of [
    ["DIV", 1200, "auto"],
    ["TEXTAREA", 1200, "auto"],
    ["PRE", 300, "auto"],
    ["PRE", 1200, "hidden"],
  ] as const) {
    const phone = fixture();
    const scroller = new Surface();
    Object.assign(scroller, { tagName, scrollWidth: width, overflowX });
    phone.path.push(scroller);
    phone.touch("touchstart", [250, 300]);
    expect(phone.touch("touchmove", [100, 300])).toBe(true);
  }
});
