// Gauges drawn as Adroit draws an account's limits: each a label and what is
// left over a bar, with what is used and when it resets under it, those
// beside each other sharing a line, and a link to the page that shows more.

import "./gauges.css";
import { element } from "./dom.ts";
import { type GaugeShown, shownGauge } from "./gauges.ts";
import { icon } from "./icons.ts";
import { webLink } from "./view-parts.ts";
import type { GaugesView } from "./work.ts";

/** How often what is drawn of the time left is read again. */
const CLOCK = 2_000;

/**
 * The gauges of `lines`, those of a line beside each other, under a link to
 * `link`, the page that shows more of them, said to be `about`, and beside
 * it `title`, the service whose they are.
 */
export function gaugeLines(
  lines: readonly (readonly GaugeShown[])[],
  link?: string,
  about = "the usage page",
  title?: string,
): HTMLElement[] {
  const shown = webLink(link);
  const drawn: HTMLElement[] = [];
  if (shown !== undefined || title) {
    drawn.push(
      element(
        "div",
        { className: title ? "usage-header" : "usage-header web-only" },
        ...(title ? [element("span", { className: "usage-title", title }, title)] : []),
        ...(shown === undefined ? [] : [web(shown, about)]),
      ),
    );
  }
  for (const line of lines.filter((one) => one.length > 0)) {
    const row = element("div", { className: "usage-gauge-line" }, ...line.map(gauge));
    row.style.setProperty("--beside", String(line.length));
    drawn.push(row);
  }
  return drawn;
}

/** A gauges view, two gauges to a line, its times kept current. */
export function gaugesView(view: GaugesView): HTMLElement {
  const drawn = element("div", { className: "details-usage" });
  ticking(drawn, () => {
    const shown = view.gauges.map((one) => shownGauge(one, Date.now()));
    const lines: GaugeShown[][] = [];
    for (let at = 0; at < shown.length; at += 2) lines.push(shown.slice(at, at + 2));
    return gaugeLines(lines, view.link);
  });
  return drawn;
}

/**
 * Has `container` hold what `draw` gives, now and again on the clock while
 * it is in the page, so that a time left reads true; one taken out of the
 * page is let go.
 */
export function ticking(container: HTMLElement, draw: () => HTMLElement[]): () => void {
  const redraw = () => container.replaceChildren(...draw());
  redraw();
  live.set(container, { redraw, placed: container.isConnected });
  clock ??= setInterval(tick, CLOCK);
  return redraw;
}

const live = new Map<HTMLElement, { redraw: () => void; placed: boolean }>();
let clock: ReturnType<typeof setInterval> | undefined;

function tick(): void {
  for (const [container, one] of live) {
    // One drawn before it is placed is kept until it has been placed once.
    if (!container.isConnected) {
      if (one.placed) live.delete(container);
      continue;
    }
    one.placed = true;
    if (container.offsetParent !== null) one.redraw();
  }
  if (live.size === 0 && clock !== undefined) {
    clearInterval(clock);
    clock = undefined;
  }
}

function gauge(shown: GaugeShown): HTMLElement {
  const fill = element("div", {
    className: `usage-gauge-fill${shown.severity === "normal" ? "" : ` ${shown.severity}`}`,
  });
  fill.style.width = `${shown.used}%`;
  return element(
    "div",
    { className: "usage-gauge" },
    element(
      "div",
      { className: "usage-gauge-head" },
      element("span", { className: "usage-gauge-label" }, shown.label),
      element("span", { className: "usage-gauge-left" }, shown.left),
    ),
    element("div", { className: "usage-gauge-track" }, fill),
    element("span", { className: "usage-gauge-note", title: shown.note }, shown.note),
  );
}

/** A link that opens `link`, said to be `about`, in the browser. */
export function web(link: string, about: string): HTMLElement {
  return element(
    "a",
    {
      className: "usage-web",
      href: link,
      target: "_blank",
      rel: "noopener noreferrer",
      title: `Open ${about} in your browser`,
    },
    icon("link", 12),
    "Web",
  );
}
