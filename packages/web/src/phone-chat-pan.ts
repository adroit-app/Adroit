/** Keep the phone conversation fixed while wide code and tables remain readable. */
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
      if (!(event.target instanceof Element)) return;
      const chat = event.target.closest("adroit-chat");
      if (!chat) return;
      // Touch targets are retargeted at Chat's shadow boundary.
      for (const node of event.composedPath()) {
        if (node === chat) break;
        if (
          node instanceof Element &&
          ["PRE", "CODE", "TABLE"].includes(node.tagName) &&
          node.scrollWidth > node.clientWidth + 1 &&
          ["auto", "scroll"].includes(getComputedStyle(node).overflowX)
        )
          return;
      }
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
