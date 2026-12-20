// A Markdown document drawn outside the Chat. `<adroit-markdown>` draws into
// the element it is in and finds Arto's stylesheet only inside a Chat's shadow
// root, so the page adopts the same sheet itself.

import { type MarkdownHost, SAFE_MARKDOWN } from "@adroit-app/chat-ui";
import embed from "@arto-app/markdown/bundles/embed.css?inline";

import { folderImages } from "./folder-images.ts";
import { keptMarkdownImages, markdownPolicy } from "./markdown-images.ts";
import type { ByteChannel } from "./opened.ts";

let adopted = false;

function prepare(): void {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(embed);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  // Arto has a link to a file call this of its host; the page hears the click instead.
  Object.assign(window, { handleMarkdownLinkClick: () => {} });
}

/** The theme the page is drawn in: the one its root names, else the system's. */
export function pageTheme(): "light" | "dark" {
  const named = document.documentElement.dataset.theme;
  if (named === "light" || named === "dark") return named;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** How one text is drawn: still being written, or with each newline a line break. */
export interface Drawing {
  streaming?: boolean;
  lineBreaks?: boolean;
}

/** `source` drawn as the Chat draws Markdown, with no HTML of its own run. */
export function drawnMarkdown(
  source: string,
  drawing: Drawing = {},
): HTMLElement & { host: MarkdownHost } {
  prepare();
  const host: MarkdownHost = { basePath: "/" };
  return Object.assign(document.createElement("adroit-markdown"), {
    source,
    policy: { ...SAFE_MARKDOWN, ...markdownPolicy(keptMarkdownImages()) },
    host,
    theme: pageTheme(),
    ...drawing,
  });
}

/**
 * The document `source` read from the file `path` on the machine whose
 * streams `open` opens, drawn as {@link drawnMarkdown} draws it, with the
 * images within `folder` it names read through that folder's ticket until it
 * is closed.
 */
export function drawnDocument(
  source: string,
  path: string,
  folder: string,
  open: (name: string) => ByteChannel,
): { element: HTMLElement; close(): void } {
  const view = drawnMarkdown(source);
  const images = folderImages(open, folder, (files) => {
    view.host = { ...view.host, files };
  });
  view.host = { basePath: path, files: images.files };
  return { element: view, close: () => images.close() };
}
