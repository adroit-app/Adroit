import type { Link } from "@adroit/link";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { machineHost, offerSessionPaths } from "../src/chat-host.ts";
import { offerWindowRequests } from "../src/chat-window.ts";
import { fakeConversation, ROOT } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Files in replies" };
export default meta;

const REPORT = "/Users/me/notes/garden 調査レポート- 水やりを省いてよいか.md";
const LIST = "/Users/me/notes/garden 植え替えの一覧（初版）.md";
const DRAFT = "/private/tmp/garden/draft.md";
const LINKED = "/Users/me/notes/作業 ログ.md";
const GONE = "/Users/me/notes/gone.md";

const reply = `Saved:

- ${REPORT}
- ${LIST}
- ${DRAFT}（下書き）
- ${GONE}
- [Work log](file://${encodeURI(LINKED)})
`;

/** A machine other than the window's that holds the files the reply names, but `gone.md`. */
const machine: Pick<Link, "ask"> = {
  async ask<Reply>(_stream: string, request: unknown): Promise<Reply> {
    const { command, args } = request as { command: string; args: { paths?: string[] } };
    const there = [REPORT, LIST, DRAFT, LINKED];
    const value =
      command === "existing_files" ? (args.paths ?? []).filter((path) => there.includes(path)) : [];
    return { op: "answered", value } as Reply;
  },
};

/** A reply that names files outside the session's folder, as text and as `file://` links. */
export const OpenedFromAReply: StoryObj = {
  render: () => {
    const frame = framed();
    inWindow(frame, SHOWN, "Session", (pane, contents) => {
      const chat = document.createElement("adroit-chat");
      chat.style.cssText = "height:100%;min-height:0;flex:1";
      offerSessionPaths(chat, machineHost(machine), ROOT);
      void offerWindowRequests(chat, {
        onThisMachine: false,
        showFile: (path) => contents.open({ kind: "file", machine: "mac-studio", path }, "tab"),
        openTab() {},
        failed(_what, error) {
          throw error;
        },
      });
      chat.connection = fakeConversation([
        {
          sessionId: "s",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "files",
            content: { type: "text", text: reply },
          },
        },
      ]);
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const items = () => [
      ...(canvasElement
        .querySelector("adroit-chat")
        ?.shadowRoot?.querySelectorAll<HTMLElement>(".message.agent li") ?? []),
    ];
    const link = (at: number) =>
      items()[at]?.querySelector<HTMLElement>("a, [data-md-link]") ?? undefined;
    await waitFor(() =>
      expect([0, 1, 2, 3, 4].map((at) => link(at)?.textContent)).toEqual([
        REPORT,
        LIST,
        DRAFT,
        undefined,
        "Work log",
      ]),
    );
    const tabs = () =>
      [...canvasElement.querySelectorAll<HTMLElement>("[role=tab]")].map((tab) => tab.textContent);
    for (const [at, path] of [
      [0, REPORT],
      [1, LIST],
      [2, DRAFT],
      [4, LINKED],
    ] as const) {
      link(at)?.click();
      const name = path.slice(path.lastIndexOf("/") + 1);
      await waitFor(() => expect(tabs().some((tab) => tab?.includes(name))).toBe(true));
      canvasElement.querySelector<HTMLElement>("[role=tab]")?.click();
      await waitFor(() => expect(link(at)).toBeDefined());
    }
  },
};
