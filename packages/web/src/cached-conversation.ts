import { type ConversationReplay, replayConversation } from "@next-adroit/chat";
import "./cached-conversation.css";
import { element } from "./dom.ts";

/** A saved conversation stays read-only until the fresh one has caught up. */
export function cachedConversation(replay: ConversationReplay, retry: () => void) {
  const chat = document.createElement("adroit-chat");
  chat.connection = replayConversation(replay);
  const label = element("span", {}, "Saved conversation · Connecting…");
  const again = element("button", { type: "button", className: "button", hidden: true }, "Retry");
  again.addEventListener("click", retry);
  chat.append(
    element(
      "div",
      { slot: "composer", className: "cached-conversation-status", role: "status" },
      label,
      again,
    ),
  );
  const preview = element("div", { className: "cached-conversation" }, chat);
  let parent: HTMLElement | undefined;
  let closed = false;
  return {
    element: preview,
    mount(into: HTMLElement) {
      if (closed) return;
      parent = into;
      parent.classList.add("has-cached-conversation");
      parent.append(preview);
    },
    failed() {
      label.textContent = "Saved conversation · Could not reconnect";
      again.hidden = false;
    },
    close() {
      closed = true;
      chat.connection = null;
      preview.remove();
      if (!parent?.querySelector(":scope > .cached-conversation"))
        parent?.classList.remove("has-cached-conversation");
    },
  };
}
