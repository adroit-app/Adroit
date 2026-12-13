type Extent = Pick<Element, "scrollLeft" | "scrollWidth" | "clientWidth">;

// Zoomed and Retina layouts leave the row a fraction of a pixel short of its end.
const SLACK = 1;

export function tabArrows({ scrollLeft, scrollWidth, clientWidth }: Extent): {
  back: boolean;
  forward: boolean;
} {
  return {
    back: scrollLeft > SLACK,
    forward: scrollLeft + clientWidth < scrollWidth - SLACK,
  };
}

export function tabPage(clientWidth: number): number {
  return Math.max(80, Math.round(clientWidth * 0.8));
}

export function wheelAcross({
  deltaX,
  deltaY,
}: Pick<WheelEvent, "deltaX" | "deltaY">): number | undefined {
  if (deltaY === 0 || Math.abs(deltaX) >= Math.abs(deltaY)) return undefined;
  return deltaY;
}
