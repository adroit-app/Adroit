// The page's scrollbars, as the Chat draws its own.

import { revealScrollbars, scrollbarStyles } from "@adroit-app/chat-ui";

/** Gives everything that scrolls in the page the Chat's scrollbars, in sight only while it is scrolled. */
export function pageScrollbars(): void {
  const sheet = scrollbarStyles.styleSheet;
  if (sheet) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  revealScrollbars(document);
}
