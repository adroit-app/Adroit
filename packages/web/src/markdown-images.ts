// Which images Markdown is drawn with: those on the machine's disk and those
// on the web, each left out until the user allows it, as kept in the browser.

import type { MarkdownPolicy } from "@adroit-app/chat-ui";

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

/** The images this browser allows. */
export function keptMarkdownImages(): MarkdownImages {
  return markdownImages(localStorage.getItem(KEY));
}

/** Keeps `images` and draws every conversation and document shown with them. */
export function keepMarkdownImages(images: MarkdownImages): void {
  localStorage.setItem(KEY, JSON.stringify(images));
  const policy = markdownPolicy(images);
  for (const chat of document.querySelectorAll("adroit-chat")) chat.markdown = policy;
  // Those the Chat draws are its own, in its shadow root: only the page's own are found.
  for (const view of document.querySelectorAll("adroit-markdown"))
    Object.assign(view, { policy: { ...Reflect.get(view, "policy"), ...policy } });
}
