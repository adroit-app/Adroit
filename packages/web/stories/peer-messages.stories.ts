import { PeerMessages } from "@adroit/chat";
import type { UpdateSessionNotification } from "@adroit-app/chat-core";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
// Written by the machine's own tests, which fail when it words them otherwise.
import notices from "../../../crates/server/tests/child-notices.json";
import headings from "../../../crates/session-host/tests/peer-headings.json";
import { fakeConversation } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Messages between sessions" };
export default meta;

const DOCS = { id: "s-efgh", code: "efgh", name: "Write the docs" };
const opened = fn();

const logged = (update: object) => ({ sessionId: "s", update }) as UpdateSessionNotification;

/** A prompt as a session host logs the one it gave its agent. */
const prompt = (messageId: string, heading: string, body: string) =>
  logged({
    sessionUpdate: "user_message",
    messageId,
    content: [heading, body].map((text) => ({ type: "text", text })),
  });

const send = (body: string) =>
  logged({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    title: "mcp__adroit__send",
    status: "completed",
    rawInput: { to: "#efgh", body },
    rawOutput: "Queued for efgh.",
  });

/** What other sessions say as rows, and the user's words one of them passed on as a prompt. */
export const Conversation: StoryObj = {
  render: () => {
    const frame = framed();
    inWindow(frame, SHOWN, "Session", (pane) => {
      const chat = document.createElement("adroit-chat");
      chat.style.cssText = "height:100%;min-height:0;flex:1";
      chat.openPeer = opened;
      const peers = new PeerMessages((named) => (named === DOCS.code ? DOCS : undefined));
      chat.connection = fakeConversation(
        [
          prompt("p1", headings.message, "The release holds #118 too."),
          prompt("p2", headings.parent, "Go on with the docs once CI is green."),
          send("Please describe the new rows in the spec."),
          prompt("p3", headings.notice, notices.waits),
          prompt("p4", headings["repeated words"], "Release it when it is done."),
        ].map((one) => peers.mark(one)),
      );
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = () => canvasElement.querySelector("adroit-chat")?.shadowRoot;
    const rows = () => [...(chat()?.querySelectorAll<HTMLElement>(".peer") ?? [])];
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(chat()?.textContent).not.toContain("Adroit peer message.");
    const sent = rows()[2];
    expect(sent?.textContent).toContain("Write the docs");
    await userEvent.click(sent?.querySelector("summary") as HTMLElement);
    const open = await waitFor(() => {
      const button = [...(sent?.querySelectorAll<HTMLElement>("button") ?? [])].find((one) =>
        one.textContent?.includes("Go to session"),
      );
      expect(button).toBeDefined();
      return button as HTMLElement;
    });
    await userEvent.click(open);
    expect(opened).toHaveBeenCalledWith(expect.objectContaining(DOCS));
  },
};
