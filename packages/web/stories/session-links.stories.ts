import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { offerSessionLinks } from "../src/session-mentions.ts";
import type { Session } from "../src/sessions.ts";
import { fakeConversation, ROOT } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Sessions named in a conversation" };
export default meta;

function session(id: string, code: string, title: string): Session {
  return {
    id,
    code,
    title,
    cwd: ROOT,
    workspace: ROOT,
    worktree: ROOT,
    agent: "claude",
    started: 0,
    running: true,
    waiting: false,
  };
}

/** A code in a reply and in the prompt being written opens the session it names. */
export const OpenedByItsCode: StoryObj = {
  render: () => {
    const frame = framed();
    inWindow(frame, SHOWN, "Session", (pane, contents) => {
      const chat = document.createElement("adroit-chat");
      chat.style.cssText = "height:100%;min-height:0;flex:1";
      const sessions = [
        session("own", "a2b3", "This one"),
        session("login", "k2m4", "Fix the login"),
        session("docs", "p7q9", "Write the docs"),
      ];
      offerSessionLinks(
        chat,
        () => sessions,
        () => "own",
        ({ id }) => contents.open({ kind: "session", machine: "mac-studio", id }, "tab"),
      );
      chat.connection = fakeConversation([
        {
          sessionId: "s",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "codes",
            content: {
              type: "text",
              text: "続きは#k2m4で進めます。`#p7q9` にも伝えました。#a2b3 はこの会話、#95 は issue です。",
            },
          },
        },
      ]);
      chat.draft = "#p7q9 の結果を待って";
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const root = () => canvasElement.querySelector("adroit-chat")?.shadowRoot;
    const links = () => [...(root()?.querySelectorAll<HTMLElement>(".message.agent a.ref") ?? [])];
    await waitFor(() => expect(links().map((l) => l.textContent)).toEqual(["#k2m4", "#p7q9"]));
    expect(links()[0]?.title).toBe("Open Fix the login");
    const tabs = () => canvasElement.querySelectorAll("[role=tab]").length;
    const before = tabs();

    links()[0]?.click();
    await waitFor(() => expect(tabs()).toBe(before + 1));

    canvasElement.querySelector<HTMLElement>("[role=tab]")?.click();
    const token = () => root()?.querySelector(".tokens .token.opens");
    await waitFor(() => expect(token()?.textContent).toBe("#p7q9"));
    const box = token()?.getBoundingClientRect() ?? new DOMRect();
    root()
      ?.querySelector(".draft textarea")
      ?.dispatchEvent(
        new MouseEvent("click", {
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
          detail: 1,
        }),
      );
    await waitFor(() => expect(tabs()).toBe(before + 2));
    canvasElement.querySelector<HTMLElement>("[role=tab]")?.click();
  },
};
