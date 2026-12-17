// The keys that move within a session's Chat, which holds its transcript above its prompt.

import type { AdroitChat } from "@adroit-app/chat-ui";

/** Where in a Chat the focus is. */
export type ChatPlace = "input" | "transcript";

/** Where in the Chat `action` moves the focus from `place`, if it stays in the Chat. */
export function chatStep(action: string, place: ChatPlace | undefined): ChatPlace | undefined {
  if (action === "chat.read" && place !== undefined) return "transcript";
  if (action === "window.up" && place === "input") return "transcript";
  if (action === "window.down" && place === "transcript") return "input";
  return undefined;
}

/** The Chat `element` is in, and where in it, crossing the shadow roots on the way. */
export function chatOf(
  element: Element | undefined,
): { chat: AdroitChat; place: ChatPlace } | undefined {
  let place: ChatPlace = "input";
  let at: Node | undefined = element;
  while (at) {
    if (at instanceof Element && at.classList.contains("parts")) place = "transcript";
    if (at instanceof Element && at.localName === "adroit-chat") {
      return { chat: at as AdroitChat, place };
    }
    const root = at.getRootNode();
    at = at.parentNode ?? (root instanceof ShadowRoot ? root.host : undefined) ?? undefined;
  }
  return undefined;
}

/** Moves the focus within the Chat that holds it, as `action` asks; false when it leaves the Chat. */
export function moveInChat(active: Element | undefined, action: string): boolean {
  const found = chatOf(active);
  const to = chatStep(action, found?.place);
  if (!found || !to) return false;
  if (to === "transcript") found.chat.focusTranscript();
  else found.chat.focusInput();
  return true;
}
