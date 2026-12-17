import { describe, expect, it } from "vitest";
import { fitViewport } from "./viewport.ts";

describe("the visible phone viewport", () => {
  it("follows the keyboard's height and Safari's pan, then removes its listeners", () => {
    const properties = new Map<string, string>();
    const root = {
      style: {
        setProperty: (key: string, value: string) => properties.set(key, value),
        removeProperty: (key: string) => properties.delete(key),
      },
    } as unknown as HTMLElement;
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
    const close = fitViewport(root, viewport);
    expect(properties.get("--viewport-height")).toBe("844px");
    viewport.height = 420;
    viewport.offsetTop = 26;
    viewport.dispatchEvent(new Event("resize"));
    expect(properties.get("--viewport-height")).toBe("420px");
    expect(properties.get("--viewport-top")).toBe("26px");
    viewport.offsetTop = 41;
    viewport.dispatchEvent(new Event("scroll"));
    expect(properties.get("--viewport-top")).toBe("41px");
    close();
    viewport.height = 800;
    viewport.dispatchEvent(new Event("resize"));
    expect(properties.size).toBe(0);
  });

  it("leaves pinch zoom to the browser instead of reflowing the app", () => {
    const properties = new Map<string, string>();
    const root = {
      style: {
        setProperty: (key: string, value: string) => properties.set(key, value),
        removeProperty: (key: string) => properties.delete(key),
      },
    } as unknown as HTMLElement;
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
    const close = fitViewport(root, viewport);
    viewport.scale = 2;
    viewport.height = 422;
    viewport.offsetTop = 80;
    viewport.dispatchEvent(new Event("resize"));
    expect(properties.get("--viewport-height")).toBe("844px");
    expect(properties.get("--viewport-top")).toBe("0px");
    close();
    expect(() => fitViewport(root, null)()).not.toThrow();
  });
});
