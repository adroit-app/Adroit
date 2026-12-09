import type { Direction } from "./layout.ts";

export function dropSide(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  x: number,
  y: number,
): Direction {
  const horizontal = x - rect.left;
  const vertical = y - rect.top;
  return (
    (
      [
        ["left", horizontal],
        ["right", rect.width - horizontal],
        ["up", vertical],
        ["down", rect.height - vertical],
      ] as Array<[Direction, number]>
    ).sort((a, b) => a[1] - b[1])[0]?.[0] ?? "right"
  );
}
