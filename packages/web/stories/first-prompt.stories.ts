import type { ContentBlock, PromptResponse } from "@adroit-app/chat-core";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { firstPromptPreview, showFirst } from "../src/first-prompt-preview.ts";
import { InitialPrompts, joinFirst } from "../src/initial-prompts.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "First Prompt" };
export default meta;

const hello: ContentBlock[] = [{ type: "text", text: "Say hello to the first prompt" }];

/** `fixture-open` opens the conversation; `fixture-taken` and `fixture-refused` answer the prompt. */
export const Starting: StoryObj = {
  render: () => {
    const frame = framed({ shown: "s-wait" });
    inWindow(frame, SHOWN, "Fix the expired login token", ({ center }) => {
      const prompts = new InitialPrompts(() => "key");
      prompts.add("s1", hello);
      const preview = firstPromptPreview(hello);
      preview.mount(center);
      let tell: (update: unknown) => void = () => {};
      const answered = new Promise<PromptResponse>((resolve, reject) => {
        window.addEventListener(
          "fixture-taken",
          () => {
            tell({ sessionUpdate: "user_message", messageId: "u1", content: hello });
            resolve({ messageId: "u1" });
          },
          { once: true },
        );
        window.addEventListener(
          "fixture-refused",
          () => reject({ code: -32603, message: "The agent refused it" }),
          { once: true },
        );
      });
      void prompts.flush(["s1"], () => answered);
      window.addEventListener("fixture-open", () => {
        const first = prompts.show("s1");
        if (!first) {
          center.replaceChildren();
          frame.element.dataset.forgotten = "true";
          return;
        }
        const chat = document.createElement("adroit-chat");
        showFirst(chat, first);
        chat.connection = {
          sessionId: "native",
          prompt: joinFirst(first, () => new Promise(() => {})),
          async cancel() {},
          connect(client) {
            tell = (update) =>
              client.sessionUpdate({ sessionId: "native", update } as Parameters<
                typeof client.sessionUpdate
              >[0]);
            // The log already says the agent works on the prompt it has not taken in.
            queueMicrotask(() => tell({ sessionUpdate: "state_update", state: "running" }));
            return () => {};
          },
        };
        center.replaceChildren(chat);
        preview.mount(center);
        void chat.updateComplete.then(() => {
          preview.close();
          frame.element.dataset.opened = "true";
        });
      });
      return { close() {} };
    });
    return frame.element;
  },
};
