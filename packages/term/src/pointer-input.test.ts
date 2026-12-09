import { expect, it } from "vitest";
import { buttonChanges, pointerInput, PointerWheel } from "./pointer-input.ts";

const geometry = { left: 10, top: 20, cols: 80, rows: 24, cellWidth: 8, cellHeight: 20 };
const event = {
  clientX: 29,
  clientY: 81,
  button: 0,
  buttons: 1,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  pointerType: "mouse",
};

it("sends one-based cell and pixel coordinates using the mouse protocol's modifier bits", () => {
  expect(pointerInput({ ...event, altKey: true, ctrlKey: true }, geometry, "press", true)).toEqual({
    type: "mouse",
    event: { action: "press", button: "left", x: 3, y: 4, px: 20, py: 62, mods: 6 },
  });
  expect(
    pointerInput({ ...event, clientX: -10, clientY: 9999 }, geometry, "release", true)?.event,
  ).toMatchObject({ x: 1, y: 24, px: 1, py: 480 });
  expect(
    pointerInput({ ...event, buttons: 0, button: -1 }, geometry, "motion", true)?.event.button,
  ).toBeNull();
  expect(
    pointerInput({ ...event, buttons: 2, button: -1 }, geometry, "drag", true)?.event.button,
  ).toBe("right");
  expect(
    pointerInput({ ...event, button: 2, buttons: 0 }, geometry, "release", true)?.event,
  ).toMatchObject({ button: "right", action: "release" });
});

it("leaves Shift selection, system modifiers and touch gestures with the browser", () => {
  expect(pointerInput(event, geometry, "press", false)).toBeUndefined();
  for (const extra of [{ shiftKey: true }, { metaKey: true }, { pointerType: "touch" }])
    expect(pointerInput({ ...event, ...extra }, geometry, "press", true)).toBeUndefined();
  expect(pointerInput(event, { ...geometry, cellWidth: 0 }, "press", true)).toBeUndefined();
});

it("accumulates precise wheel motion and bounds an individual event's reports", () => {
  const wheel = new PointerWheel();
  expect(wheel.buttons({ deltaX: 0, deltaY: 20, deltaMode: 0 })).toEqual([]);
  expect(wheel.buttons({ deltaX: 0, deltaY: 20, deltaMode: 0 })).toEqual(["wheel_down"]);
  expect(wheel.buttons({ deltaX: 0, deltaY: -120, deltaMode: 0 })).toEqual([
    "wheel_up",
    "wheel_up",
    "wheel_up",
  ]);
  expect(wheel.buttons({ deltaX: 1, deltaY: 0, deltaMode: 1 })).toEqual(["wheel_right"]);
  expect(wheel.buttons({ deltaX: 0, deltaY: Infinity, deltaMode: 0 })).toEqual([]);
  expect(wheel.buttons({ deltaX: 0, deltaY: 1e9, deltaMode: 0 })).toHaveLength(32);
});

it("reports every button transition when a pointer event carries a mouse-button chord", () => {
  expect(buttonChanges(0, 1)).toEqual([{ action: "press", button: 0 }]);
  expect(buttonChanges(1, 3)).toEqual([{ action: "press", button: 2 }]);
  expect(buttonChanges(3, 2)).toEqual([{ action: "release", button: 0 }]);
  expect(buttonChanges(2, 0)).toEqual([{ action: "release", button: 2 }]);
  expect(buttonChanges(5, 0)).toEqual([
    { action: "release", button: 0 },
    { action: "release", button: 1 },
  ]);
  expect(buttonChanges(3, 3)).toEqual([]);
});
