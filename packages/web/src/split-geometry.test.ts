import { expect, it } from "vitest";
import type { LayoutNode, SplitNode } from "./layout.ts";
import { resizeRatio } from "./split-geometry.ts";

function columns(count: number, prefix: string): LayoutNode {
  const first: LayoutNode = {
    kind: "pane",
    id: prefix,
    resource: { kind: "session", machine: "local", id: prefix },
  };
  return count === 1
    ? first
    : {
        kind: "split",
        id: `s-${prefix}`,
        axis: "columns",
        ratio: 0.5,
        first,
        second: columns(count - 1, `${prefix}-next`),
      };
}
it("keeps the same share when the divider moves along its current border beside nested gutters", () => {
  for (const [left, right, border] of [
    [1, 9, 477.5],
    [9, 1, 517.5],
  ] as const) {
    const node: SplitNode = {
      kind: "split",
      id: "root",
      axis: "columns",
      ratio: 0.5,
      first: columns(left, "left"),
      second: columns(right, "right"),
    };
    expect(resizeRatio(node, border, 1000)).toBeCloseTo(0.5, 10);
    expect(resizeRatio(node, border + 95.5, 1000)).toBeCloseTo(0.6, 10);
    expect(resizeRatio(node, 0, 0)).toBe(0.5);
  }
});
