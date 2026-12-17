import { type ConversationReplay, replayConversation } from "@next-adroit/chat";
import "./cached-conversation.css";
import { element } from "./dom.ts";

/** A saved conversation stays read-only until the fresh one has caught up. */
export function cachedConversation(replay: ConversationReplay, retry: () => void) {
  const chat = document.createElement("adroit-chat");
  chat.connection = replayConversation(replay);
  const label = element("strong", {}, "Reconnecting");
  const hint = element("span", {}, "Recent conversation · You can keep reading");
  const again = element("button", { type: "button", className: "button", hidden: true }, "Retry");
  again.addEventListener("click", retry);
  chat.append(
    element(
      "div",
      { slot: "composer", className: "cached-conversation-status", role: "status" },
      element("span", { className: "conversation-connecting-mark", ariaHidden: "true" }),
      element("div", { className: "cached-conversation-message" }, label, hint),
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
      label.textContent = "Connection interrupted";
      hint.textContent = "Your saved conversation is still available";
      preview.classList.add("connection-failed");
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
