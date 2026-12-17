/** A phone conversation reads vertically, even when a nested scroller can pan sideways. */
export function bindPhoneChatPan(
  center: HTMLElement,
  narrow: Pick<MediaQueryList, "matches">,
): void {
  let gesture: { x: number; y: number; horizontal: boolean } | undefined;
  const reset = () => {
    gesture = undefined;
  };
  center.addEventListener(
    "touchstart",
    (event) => {
      reset();
      if (!narrow.matches || event.touches.length !== 1) return;
      if (!(event.target instanceof Element) || !event.target.closest("adroit-chat")) return;
      const point = event.touches.item(0);
      if (point) gesture = { x: point.clientX, y: point.clientY, horizontal: false };
    },
    { capture: true, passive: false },
  );
  center.addEventListener(
    "touchmove",
    (event) => {
      if (!narrow.matches || event.touches.length !== 1) {
        reset();
        return;
      }
      const point = event.touches.item(0);
      if (!gesture || !point) return;
      const x = Math.abs(point.clientX - gesture.x);
      const y = Math.abs(point.clientY - gesture.y);
      // Reject horizontal movement before the browser pans, without treating a tap as a drag.
      if (x >= 4 && x > y) gesture.horizontal = true;
      if (gesture.horizontal && event.cancelable) event.preventDefault();
    },
    { capture: true, passive: false },
  );
  center.addEventListener("touchend", reset, { capture: true });
  center.addEventListener("touchcancel", reset, { capture: true });
}
