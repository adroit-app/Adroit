/** The visible area changes when Safari pans a focused field above its keyboard. */
type Viewport = Pick<
  VisualViewport,
  "width" | "height" | "offsetTop" | "scale" | "addEventListener" | "removeEventListener"
>;

/** What the page is told of besides its viewport. */
export interface Typing {
  /** Where focus moving is told. */
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Whether what has the focus is typed in, which is all that opens a keyboard. */
  typing(): boolean;
  /** The page's height as the browser lays it out. */
  height(): number;
}

/** A keyboard covers more than this; the bar shown beside a hardware one covers less. */
const KEYBOARD = 100;

const inPage = (): Typing => ({
  events: document,
  typing,
  height: () => window.innerHeight,
});

export function fitViewport(
  root: HTMLElement,
  // Without touch no keyboard covers the page, and asking for the viewport as
  // the focus moves would lay the whole page out each time.
  viewport: Viewport | null = navigator.maxTouchPoints > 0 ? window.visualViewport : null,
  page: Typing = inPage(),
): () => void {
  if (!viewport) return () => {};
  let resting = { width: 0, height: 0 };
  let covered = false;
  // iOS keeps telling the home indicator's inset while the keyboard covers it.
  const cover = (now: boolean) => {
    if (now === covered) return;
    covered = now;
    if (now) root.style.setProperty("--safe-bottom", "0px");
    else root.style.removeProperty("--safe-bottom");
  };
  const clear = () => {
    root.style.removeProperty("--viewport-height");
    root.style.removeProperty("--viewport-top");
    cover(false);
  };
  const draw = () => {
    // iOS can leave the viewport short or panned after its keyboard closes, so
    // without one the page's own layout is kept rather than what it reports.
    if (!page.typing()) {
      if (viewport.scale === 1) resting = { width: viewport.width, height: viewport.height };
      clear();
      return;
    }
    // Reflowing at a zoomed size would fight the user's pinch gesture.
    if (viewport.scale !== 1) return;
    root.style.setProperty("--viewport-height", `${viewport.height}px`);
    root.style.setProperty("--viewport-top", `${viewport.offsetTop}px`);
    // Turned since, the phone is no longer the height it was without a keyboard.
    const before = resting.width === viewport.width ? resting.height : 0;
    cover(Math.max(before, page.height()) - viewport.height > KEYBOARD);
  };
  // Between two fields nothing has the focus for a moment.
  const left = () => setTimeout(draw);
  viewport.addEventListener("resize", draw);
  viewport.addEventListener("scroll", draw);
  page.events.addEventListener("focusin", draw);
  page.events.addEventListener("focusout", left);
  draw();
  return () => {
    viewport.removeEventListener("resize", draw);
    viewport.removeEventListener("scroll", draw);
    page.events.removeEventListener("focusin", draw);
    page.events.removeEventListener("focusout", left);
    clear();
  };
}

const UNTYPED = /^(?:button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;

/** Whether `node` is typed in or chosen from, by which iOS zooms to small text. */
function isField(node: unknown): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (node instanceof HTMLInputElement) return !UNTYPED.test(node.type);
  return node.matches("textarea, select") || node.isContentEditable;
}

function typing(): boolean {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return isField(active);
}

/** How long after a tap or a key what it opens may still take the focus, in ms. */
const OPENING = 500;

/**
 * Keeps iOS from zooming into a field whose text is under 16px, which pushes
 * Send out of sight. The limit is only there around typing, since a home-screen
 * app would otherwise lose pinching the page.
 */
export function keepFocusUnzoomed(page: Document = document): void {
  // Only iOS zooms into a field, and only its browsers know this property.
  if (!CSS.supports("-webkit-touch-callout", "none")) return;
  const meta = page.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  const free = meta.content;
  const limit = (limited: boolean) => {
    const content = limited ? `${free}, maximum-scale=1` : free;
    if (meta.content !== content) meta.content = content;
  };
  // iOS reads the limit as the field takes the focus, before the page is told of it.
  page.addEventListener(
    "touchstart",
    (event) => limit(typing() || event.composedPath().some(isField)),
    { capture: true, passive: true },
  );
  let opening: ReturnType<typeof setTimeout> | undefined;
  // A tap or a key can lead to a field elsewhere, even within one shadow root,
  // where the page is told of no focus moving.
  const leads = () => {
    limit(true);
    clearTimeout(opening);
    opening = setTimeout(() => limit(typing()), OPENING);
  };
  page.addEventListener("click", leads, { capture: true });
  page.addEventListener("keydown", leads, { capture: true });
  // A field can take the focus without a tap, and be typed in later.
  page.addEventListener("focusin", () => {
    if (typing()) limit(true);
  });
  page.addEventListener("focusout", () => setTimeout(() => limit(typing())));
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
