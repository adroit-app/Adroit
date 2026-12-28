import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { fakeConversation } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Progress rows" };
export default meta;

/** An entry as a session host logs it for a script's progress. */
const row = (status: string, progress: Record<string, unknown>) => ({
  sessionId: "s",
  update: {
    sessionUpdate: "tool_call_update" as const,
    toolCallId: "adroit-progress-1",
    title: "Convert the images to WebP",
    kind: "other" as const,
    status: status as "in_progress",
    _meta: {
      adroitChat: {
        progress: { total: 840, now: null, startedAt: Date.now() - 68_000, ...progress },
      },
    },
  },
});

/** A script that has handled a part of its items, one of them in vain. */
export const UnderWay: StoryObj = {
  render: () => {
    const frame = framed();
    inWindow(frame, SHOWN, "Session", (pane) => {
      const chat = document.createElement("adroit-chat");
      chat.style.cssText = "height:100%;min-height:0;flex:1";
      chat.connection = fakeConversation([
        row("in_progress", { done: 0, failed: 0, at: Date.now() - 68_000 }),
        row("in_progress", {
          done: 311,
          failed: 1,
          now: "assets/icons/toolbar/arrow-left.png",
          failures: ["assets/photos/hero-2x.png"],
          at: Date.now(),
        }),
      ]);
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const bars = () => [
      ...(canvasElement
        .querySelector("adroit-chat")
        ?.shadowRoot?.querySelectorAll<HTMLElement>('[role="progressbar"]') ?? []),
    ];
    await waitFor(() => expect(bars()).toHaveLength(1));
    expect(bars()[0]?.getAttribute("aria-valuenow")).toBe("312");
    expect(bars()[0]?.getAttribute("aria-valuemax")).toBe("840");
  },
};
