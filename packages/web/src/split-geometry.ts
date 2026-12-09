import { splitParts, type SplitNode } from "./layout.ts";

// Logical shares exclude nested gutters; drawing and dragging use the same conversion.
export const splitGap = 5;
export function splitTracks(node: SplitNode): string {
  const first = splitParts(node.first, node.axis).length;
  const second = splitParts(node.second, node.axis).length;
  const extra = splitGap * (first - 1) - node.ratio * splitGap * (first + second - 1);
  return `minmax(0, calc(${node.ratio * 100}% + ${extra}px)) ${splitGap}px minmax(0, 1fr)`;
}
export function resizeRatio(node: SplitNode, position: number, extent: number): number {
  const first = splitParts(node.first, node.axis).length;
  const second = splitParts(node.second, node.axis).length;
  const available = extent - splitGap * (first + second - 1);
  return available > 0 ? (position - splitGap * (first - 1)) / available : node.ratio;
}
