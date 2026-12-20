import { describe, expect, it } from "vitest";
import { tellsOf, ZOOM_LEVELS, zoomLabel, zoomLevel, zoomStep } from "./window-settings.ts";

describe("zoomLevel", () => {
  it("keeps a level the window can be zoomed to, and actual size otherwise", () => {
    expect(zoomLevel("1.25")).toBe(1.25);
    expect(zoomLevel(null)).toBe(1);
    expect(zoomLevel("3")).toBe(1);
    expect(zoomLevel("large")).toBe(1);
  });
});

describe("zoomStep", () => {
  it("zooms in and out a level at a time", () => {
    expect(zoomStep(1, 1)).toBe(1.1);
    expect(zoomStep(1, -1)).toBe(0.9);
  });

  it("stays at the largest and the smallest level", () => {
    expect(zoomStep(ZOOM_LEVELS.at(-1) ?? 0, 1)).toBe(ZOOM_LEVELS.at(-1));
    expect(zoomStep(ZOOM_LEVELS[0] ?? 0, -1)).toBe(ZOOM_LEVELS[0]);
  });

  it("steps from between two levels to the next one in that direction", () => {
    expect(zoomStep(1.05, 1)).toBe(1.1);
    expect(zoomStep(1.05, -1)).toBe(1);
  });
});

describe("zoomLabel", () => {
  it("is the level in percent", () => {
    expect(zoomLabel(0.67)).toBe("67%");
    expect(zoomLabel(1.25)).toBe("125%");
  });
});

describe("tellsOf", () => {
  it("is on unless it was turned off", () => {
    expect(tellsOf(null, null)).toBe(true);
    expect(tellsOf("off", null)).toBe(false);
    expect(tellsOf("on", null)).toBe(true);
  });

  it("stays off where every notification was turned off at once, until it is chosen itself", () => {
    expect(tellsOf(null, "off")).toBe(false);
    expect(tellsOf("off", "off")).toBe(false);
    expect(tellsOf("on", "off")).toBe(true);
  });
});
