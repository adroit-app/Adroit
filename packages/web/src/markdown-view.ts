// A Markdown document drawn outside the Chat. `<adroit-markdown>` draws into
// the element it is in and finds Arto's stylesheet only inside a Chat's shadow
// root, so the page adopts the same sheet itself.

import { SAFE_MARKDOWN } from "@adroit-app/chat-ui";
import embed from "@arto-app/markdown/bundles/embed.css?inline";

let adopted = false;

function adoptSheet(): void {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(embed);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** The theme the page is drawn in: the one its root names, else the system's. */
export function pageTheme(): "light" | "dark" {
  const named = document.documentElement.dataset.theme;
  if (named === "light" || named === "dark") return named;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** `source` drawn as the Chat draws Markdown, with no HTML of its own run. */
export function drawnMarkdown(source: string): HTMLElement {
  adoptSheet();
  const view = document.createElement("adroit-markdown");
  Object.assign(view, {
    source,
    policy: SAFE_MARKDOWN,
    host: { basePath: "/" },
    theme: pageTheme(),
  });
  return view;
}
