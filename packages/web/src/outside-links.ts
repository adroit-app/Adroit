// Opening what leads out of the page in the system's browser, from the desktop
// app: its webview opens no tab, so a link asking for one would do nothing.

import { isLocal } from "./page-address.ts";

/**
 * Hands each link pressed in `view` to what its own machine serves to `open`;
 * `outside` says whether the press asks for the system's browser.
 */
export function openLocalLinks(
  view: EventTarget,
  open: (url: string, outside: boolean) => void,
): void {
  const pressed = (event: Event) => {
    if (event.defaultPrevented) return;
    const url = event.composedPath().map(hrefOf).find(Boolean);
    if (url === undefined || !isLocal(url)) return;
    event.preventDefault();
    open(url, asksOutside(event));
  };
  view.addEventListener("click", pressed);
  view.addEventListener("auxclick", (event) => {
    if ("button" in event && event.button === 1) pressed(event);
  });
}

/** Whether a press asks for a tab of the browser's rather than of this window. */
export function asksOutside(event: Event): boolean {
  return (
    ("metaKey" in event && event.metaKey === true) ||
    ("ctrlKey" in event && event.ctrlKey === true) ||
    ("button" in event && event.button === 1)
  );
}

/** Hands each link pressed in `view` that leaves the page at `origin` to `open`. */
export function openLinksOutside(
  view: EventTarget,
  origin: string,
  open: (url: string) => void,
): void {
  const pressed = (event: Event) => {
    if (event.defaultPrevented) return;
    const url = event.composedPath().map(hrefOf).find(Boolean);
    if (url === undefined || !leaves(url, origin)) return;
    event.preventDefault();
    open(url);
  };
  view.addEventListener("click", pressed);
  view.addEventListener("auxclick", (event) => {
    if ("button" in event && event.button === 1) pressed(event);
  });
}

function hrefOf(node: EventTarget): string | undefined {
  return "href" in node && typeof node.href === "string" ? node.href : undefined;
}

function leaves(url: string, origin: string): boolean {
  return /^https?:/.test(url) && !url.startsWith(`${origin}/`);
}
