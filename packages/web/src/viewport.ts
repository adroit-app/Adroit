/** The visible area changes when Safari pans a focused field above its keyboard. */
type Viewport = Pick<
  VisualViewport,
  "height" | "offsetTop" | "scale" | "addEventListener" | "removeEventListener"
>;

export function fitViewport(
  root: HTMLElement,
  viewport: Viewport | null = window.visualViewport,
): () => void {
  if (!viewport) return () => {};
  const draw = () => {
    // Reflowing at a zoomed size would fight the user's pinch gesture.
    if (viewport.scale !== 1) return;
    root.style.setProperty("--viewport-height", `${viewport.height}px`);
    root.style.setProperty("--viewport-top", `${viewport.offsetTop}px`);
  };
  viewport.addEventListener("resize", draw);
  viewport.addEventListener("scroll", draw);
  draw();
  return () => {
    viewport.removeEventListener("resize", draw);
    viewport.removeEventListener("scroll", draw);
    root.style.removeProperty("--viewport-height");
    root.style.removeProperty("--viewport-top");
  };
}

/** The rectangle for floating controls, including a panned keyboard viewport. */
export function safeViewport(): DOMRect {
  const probe = document.createElement("div");
  probe.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;
    top:calc(var(--viewport-top, 0px) + var(--safe-top, 0px));
    left:var(--safe-left, 0px);
    width:calc(100% - var(--safe-left, 0px) - var(--safe-right, 0px));
    height:calc(var(--viewport-height, 100dvh) - var(--safe-top, 0px) - var(--safe-bottom, 0px));`;
  document.body.append(probe);
  const bounds = probe.getBoundingClientRect();
  probe.remove();
  return bounds;
}
