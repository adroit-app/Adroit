import { expect, it } from "vitest";
import { block } from "./blocks.ts";

it("fills complete and fractional cells without leaving font-glyph seams", () => {
  expect(block("█")).toEqual({ alpha: 1, parts: [[0, 0, 1, 1]] });
  expect(block("▀")).toEqual({ alpha: 1, parts: [[0, 0, 1, 0.5]] });
  expect(block("▁")).toEqual({ alpha: 1, parts: [[0, 0.875, 1, 1]] });
  expect(block("▏")).toEqual({ alpha: 1, parts: [[0, 0, 0.125, 1]] });
});
it("keeps shade density and quadrant geometry shared by the renderer candidates", () => {
  expect(block("░")).toEqual({ alpha: 0.25, parts: [[0, 0, 1, 1]] });
  expect(block("▚")).toEqual({
    alpha: 1,
    parts: [
      [0, 0, 0.5, 0.5],
      [0.5, 0.5, 1, 1],
    ],
  });
  expect(block("a")).toBeUndefined();
});
