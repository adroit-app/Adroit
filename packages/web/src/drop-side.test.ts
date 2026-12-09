import { expect, it } from "vitest";
import { dropSide } from "./drop-side.ts";

it("uses the nearest physical edge even when the pane is much wider or taller", () => {
  expect(dropSide({ left: 50, top: 70, width: 1000, height: 200 }, 150, 100)).toBe("up");
  expect(dropSide({ left: 50, top: 70, width: 200, height: 1000 }, 80, 170)).toBe("left");
  expect(dropSide({ left: 50, top: 70, width: 1000, height: 200 }, 1040, 170)).toBe("right");
  expect(dropSide({ left: 50, top: 70, width: 1000, height: 200 }, 550, 265)).toBe("down");
});
