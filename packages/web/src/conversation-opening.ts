import "./cached-conversation.css";
import { element } from "./dom.ts";

/** Brief connections finish without flashing a waiting page. */
export function conversationOpening(parent: HTMLElement, title = "Opening conversation") {
  const status = element(
    "div",
    { className: "conversation-opening", role: "status", hidden: true },
    element("span", { className: "conversation-connecting-mark", ariaHidden: "true" }),
    element(
      "div",
      {},
      element("strong", {}, title),
      element(
        "p",
        {},
        "Your conversation will appear here. You can switch sessions while you wait.",
      ),
    ),
  );
  parent.append(status);
  const timer = setTimeout(() => {
    status.hidden = false;
  }, 250);
  return {
    close() {
      clearTimeout(timer);
      status.remove();
    },
  };
}
