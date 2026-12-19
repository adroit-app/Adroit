import "./cached-conversation.css";
import type { ChatState, ContentBlock } from "@adroit-app/chat-core";
import type { AdroitChat } from "@adroit-app/chat-ui";
import type { Preview } from "./cached-opening.ts";
import { element } from "./dom.ts";
import type { FirstPrompt } from "./initial-prompts.ts";

/**
 * Has `chat` show `prompt` as sent. Called before the Chat gets its
 * connection: a prompt sent once the Chat heard that the agent works would be
 * shown as queued behind that work, which is the prompt's own.
 */
export function sendOnConnect(chat: AdroitChat, prompt: ContentBlock[]): void {
  chat.addEventListener("controller-change", () => chat.controller?.send(prompt), { once: true });
}

/**
 * Has `chat` show `first` and how it fares. Refused, it is kept for the next
 * Chat of the session until it is sent again or taken back in this one.
 */
export function showFirst(chat: AdroitChat, first: FirstPrompt): void {
  sendOnConnect(chat, first.prompt);
  chat.addEventListener(
    "controller-change",
    () => {
      const controller = chat.controller;
      if (!controller) return;
      first.answer.catch(() => {
        const stop = controller.subscribe((state) => {
          if (holdsRefused(state, first.prompt)) return;
          stop();
          first.forget();
        });
      });
    },
    { once: true },
  );
}

function holdsRefused({ pending, signIn, retry }: ChatState, prompt: ContentBlock[]): boolean {
  return (
    pending.some((one) => one.prompt === prompt && one.error !== null) ||
    signIn?.retry?.prompt === prompt ||
    retry?.prompt === prompt
  );
}

/** The prompt a session is started with, shown until its conversation can show it. */
export function firstPromptPreview(prompt: ContentBlock[], theme?: "light" | "dark"): Preview {
  const chat = document.createElement("adroit-chat");
  if (theme !== undefined) chat.theme = theme;
  sendOnConnect(chat, prompt);
  chat.connection = {
    sessionId: "",
    prompt: () => new Promise(() => {}),
    async cancel() {},
    connect: () => () => {},
  };
  chat.append(
    element(
      "div",
      { slot: "composer", className: "cached-conversation-status", role: "status" },
      element("span", { className: "conversation-connecting-mark", ariaHidden: "true" }),
      element(
        "div",
        { className: "cached-conversation-message" },
        element("strong", {}, "Starting your agent"),
        element("span", {}, "You can switch sessions while you wait"),
      ),
    ),
  );
  const preview = element("div", { className: "cached-conversation" }, chat);
  let parent: HTMLElement | undefined;
  let closed = false;
  return {
    // It is no saved conversation to fall back on when the session cannot open.
    available: false,
    mount(into) {
      if (closed) return;
      parent = into;
      parent.classList.add("has-cached-conversation");
      parent.append(preview);
    },
    failed() {},
    close() {
      if (closed) return;
      closed = true;
      chat.connection = null;
      preview.remove();
      if (!parent?.querySelector(":scope > .cached-conversation"))
        parent?.classList.remove("has-cached-conversation");
    },
  };
}
