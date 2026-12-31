// Which images Markdown is drawn with: those on the machine's disk and those
// on the web, each left out until the user allows it, as kept in the browser.

import type { AdroitChat, MarkdownPolicy } from "@adroit-app/chat-ui";

export interface MarkdownImages {
  /** Images within the folder the Markdown is drawn from. */
  local: boolean;
  /** Images from another host, whose loading tells that host it was read. */
  web: boolean;
}

const KEY = "adroit.markdown-images";

/** What `stored` allows; nothing it does not name as allowed. */
export function markdownImages(stored: string | null): MarkdownImages {
  let kept: unknown;
  try {
    kept = JSON.parse(stored ?? "null");
  } catch {
    kept = null;
  }
  const allowed = (kind: string) =>
    typeof kept === "object" && kept !== null && kind in kept
      ? (kept as Record<string, unknown>)[kind] === true
      : false;
  return { local: allowed("local"), web: allowed("web") };
}

/** The renderer's policy for `images`, over its safe defaults. */
export function markdownPolicy(
  images: MarkdownImages,
): Pick<MarkdownPolicy, "localImages" | "remoteImages"> {
  return {
    localImages: images.local ? "inline" : "block",
    remoteImages: images.web ? "load" : "block",
  };
}

/** The images this browser allows, as `storage` keeps them. */
export function keptMarkdownImages(
  storage: Pick<Storage, "getItem"> = localStorage,
): MarkdownImages {
  return markdownImages(storage.getItem(KEY));
}

/** Where a window shows Markdown: its conversations and its documents. */
export interface MarkdownShown {
  querySelectorAll(selector: "adroit-chat"): Iterable<Pick<AdroitChat, "markdown">>;
  querySelectorAll(selector: "adroit-markdown"): Iterable<object>;
}

/** Draws every conversation and document `shown` with `images`. */
export function drawMarkdownImages(images: MarkdownImages, shown: MarkdownShown = document): void {
  const policy = markdownPolicy(images);
  for (const chat of shown.querySelectorAll("adroit-chat")) chat.markdown = policy;
  // Those the Chat draws are its own, in its shadow root: only the page's own are found.
  for (const view of shown.querySelectorAll("adroit-markdown"))
    Object.assign(view, { policy: { ...Reflect.get(view, "policy"), ...policy } });
}

/** Keeps `images` for this browser and draws what this window shows with them. */
export function keepMarkdownImages(images: MarkdownImages): void {
  localStorage.setItem(KEY, JSON.stringify(images));
  drawMarkdownImages(images);
}

/**
 * Draws what this window shows with the images chosen in another window of
 * this browser, where the settings may be: on the desktop they are a window
 * of their own. `changed` tells the key of each change to the browser's
 * storage made elsewhere, none when it was cleared.
 */
export function followKeptMarkdownImages(
  shown: MarkdownShown = document,
  storage: Pick<Storage, "getItem"> = localStorage,
  changed: (told: (key: string | null) => void) => void = (told) =>
    addEventListener("storage", (event) => told(event.key)),
): void {
  changed((key) => {
    if (key === null || key === KEY) drawMarkdownImages(keptMarkdownImages(storage), shown);
  });
}
