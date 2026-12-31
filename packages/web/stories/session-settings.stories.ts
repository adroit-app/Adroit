import { type Channel, sessionChat } from "@adroit/chat";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Session settings" };
export default meta;

const settings = (model: string) => [
  {
    type: "select",
    configId: "model",
    category: "model",
    name: "Model",
    currentValue: model,
    options: [
      { value: "opus", name: "Opus" },
      { value: "sonnet", name: "Sonnet" },
    ],
  },
];

/** A running session's stream, whose agent makes each change it is asked for. */
function runningSession(): Channel {
  const replies: Uint8Array[] = [];
  let waiting: ((message: Uint8Array | undefined) => void) | undefined;
  const reply = (said: unknown) => {
    const message = new TextEncoder().encode(`${JSON.stringify(said)}\n`);
    if (waiting) waiting(message);
    else replies.push(message);
    waiting = undefined;
  };
  const answer = (id: unknown, result: unknown) =>
    reply({ op: "acp", acp: { jsonrpc: "2.0", id, result } });
  let line = "";
  return {
    async send(message) {
      line += new TextDecoder().decode(message);
      if (!line.endsWith("\n")) return;
      const { op, acp } = JSON.parse(line);
      line = "";
      if (op === "subscribe") {
        const update = { sessionUpdate: "config_option_update", configOptions: settings("opus") };
        const params = { sessionId: "s", update };
        reply({ op: "hello", acp: { protocol: 2, sdk: "story" }, session: "s" });
        reply({ op: "entry", seq: 1, at: 0, acp: { method: "session/update", params } });
        reply({ op: "caught_up", last: 1 });
      } else if (acp?.method === "initialize") {
        answer(acp.id, { protocolVersion: 2, capabilities: {} });
      } else if (acp?.method === "session/set_config_option") {
        answer(acp.id, { configOptions: settings(acp.params.value) });
      }
    },
    recv: async () => replies.shift() ?? new Promise((resolve) => (waiting = resolve)),
    close() {},
  };
}

/** The model picked beside the prompt of a session that already runs. */
export const ChangedWhileItRuns: StoryObj = {
  render: () => {
    const frame = framed();
    inWindow(frame, SHOWN, "Session", (pane) => {
      const chat = document.createElement("adroit-chat");
      chat.style.cssText = "height:100%;min-height:0;flex:1";
      void sessionChat(runningSession()).then((connection) => {
        chat.connection = connection;
      });
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const picks = () => canvasElement.querySelector("adroit-chat")?.shadowRoot;
    const model = () =>
      picks()?.querySelector<HTMLElement>('.composer-pick[data-config-id="model"]');
    await waitFor(() => expect(model()?.textContent).toContain("Opus"));

    model()?.querySelector("button")?.click();
    const sonnet = () =>
      [...(picks()?.querySelectorAll<HTMLElement>("[role=option]") ?? [])].find((one) =>
        one.textContent?.includes("Sonnet"),
      );
    await waitFor(() => expect(sonnet()).toBeDefined());
    sonnet()?.click();

    await waitFor(() => expect(model()?.querySelector("button")?.textContent).toContain("Sonnet"));
    expect(picks()?.querySelector(".config-error")).toBeNull();
  },
};
