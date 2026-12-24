import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitViewport } from "./viewport.ts";

function phone() {
  const properties = new Map<string, string>();
  const root = {
    style: {
      setProperty: (key: string, value: string) => properties.set(key, value),
      removeProperty: (key: string) => properties.delete(key),
    },
  } as unknown as HTMLElement;
  const viewport = Object.assign(new EventTarget(), {
    width: 390,
    height: 844,
    offsetTop: 0,
    scale: 1,
  });
  const events = new EventTarget();
  const page = { events, focused: false, typing: () => page.focused, height: () => 844 };
  const show = (
    now: Partial<Pick<typeof viewport, "width" | "height" | "offsetTop" | "scale">>,
  ) => {
    Object.assign(viewport, now);
    viewport.dispatchEvent(new Event("resize"));
  };
  const focus = (focused: boolean) => {
    page.focused = focused;
    events.dispatchEvent(new Event(focused ? "focusin" : "focusout"));
    vi.runAllTimers();
  };
  return { properties, root, viewport, page, show, focus };
}

describe("the visible phone viewport", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("follows the keyboard's height and Safari's pan, then removes its listeners", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    const close = fitViewport(root, viewport, page);
    focus(true);
    show({ height: 420, offsetTop: 26 });
    expect(properties.get("--viewport-height")).toBe("420px");
    expect(properties.get("--viewport-top")).toBe("26px");
    viewport.offsetTop = 41;
    viewport.dispatchEvent(new Event("scroll"));
    expect(properties.get("--viewport-top")).toBe("41px");
    close();
    show({ height: 400 });
    focus(true);
    expect(properties.size).toBe(0);
  });

  it("drops the height and pan iOS still reports once the keyboard has closed", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    fitViewport(root, viewport, page);
    focus(true);
    show({ height: 420, offsetTop: 200 });
    focus(false);
    expect(properties.size).toBe(0);
    show({ height: 820, offsetTop: 24 });
    expect(properties.size).toBe(0);
  });

  it("keeps the keyboard's height while the focus moves between fields", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    fitViewport(root, viewport, page);
    focus(true);
    show({ height: 420 });
    page.focused = false;
    page.events.dispatchEvent(new Event("focusout"));
    expect(properties.get("--viewport-height")).toBe("420px");
    focus(true);
    expect(properties.get("--viewport-height")).toBe("420px");
  });

  it("leaves no room for the home indicator while the keyboard covers it", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    fitViewport(root, viewport, page);
    focus(true);
    expect(properties.has("--safe-bottom")).toBe(false);
    show({ height: 420 });
    expect(properties.get("--safe-bottom")).toBe("0px");
    // Only the bar beside a hardware keyboard.
    show({ height: 789 });
    expect(properties.has("--safe-bottom")).toBe(false);
  });

  it("knows the keyboard where the page's height shrinks with it", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    page.height = () => viewport.height;
    fitViewport(root, viewport, page);
    focus(true);
    show({ height: 420 });
    expect(properties.get("--safe-bottom")).toBe("0px");
  });

  it("takes no turn of the phone for a keyboard", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    page.height = () => viewport.height;
    fitViewport(root, viewport, page);
    focus(true);
    show({ width: 844, height: 390 });
    expect(properties.get("--viewport-height")).toBe("390px");
    expect(properties.has("--safe-bottom")).toBe(false);
  });

  it("leaves pinch zoom to the browser instead of reflowing the app", () => {
    const { properties, root, viewport, page, show, focus } = phone();
    fitViewport(root, viewport, page);
    focus(true);
    show({ scale: 2, height: 422, offsetTop: 80 });
    expect(properties.get("--viewport-height")).toBe("844px");
    expect(properties.get("--viewport-top")).toBe("0px");
    expect(() => fitViewport(root, null, page)()).not.toThrow();
  });
});
