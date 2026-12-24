// Opening what leads out of the page in the system's browser, from the desktop
// and iOS apps: their webviews open no tab, so a link asking for one would do
// nothing.

import type { Invoke } from "@adroit/link/shell";

/** Opens `url` as the phone opens links, by the iOS app's core. */
export function openFromPhone(invoke: Invoke, url: string): Promise<void> {
  return invoke("plugin:opener|open_url", { url });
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
