import { type Channel, type ConversationReplay, sessionChat } from "@adroit/chat";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { PromptDrafts } from "../src/prompt-drafts.ts";
import { showsAgain, UnsettledPrompts } from "../src/unsettled.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Unsettled Prompt" };
export default meta;

interface Said {
  op: string;
  from?: number;
  before?: number;
  acp?: { id?: string | number; method?: string; params?: Record<string, unknown> };
}

/** A session host that keeps a log across connections, and an agent slow to take a prompt in. */
class Host {
  readonly #log: { seq: number; at: number; acp: unknown }[] = [];
  readonly #clients = new Set<(reply: unknown) => void>();
  #waiting: (() => void)[] = [];
  /** Prompts sent no longer reach the host, as when the stream is cut under them. */
  deaf = false;

  constructor() {
    this.#update({
      sessionUpdate: "agent_message",
      messageId: "a0",
      content: [{ type: "text", text: "Earlier answer" }],
    });
  }

  #entry(acp: unknown): void {
    const entry = { seq: this.#log.length + 1, at: 0, acp };
    this.#log.push(entry);
    for (const tell of this.#clients) tell({ op: "entry", ...entry });
  }

  #update(update: unknown): void {
    this.#entry({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } });
  }

  take(): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    const prompts = this.#log.filter(
      ({ acp }) => (acp as { method?: string }).method === "session/prompt",
    );
    const first = prompts[0]?.acp as { params?: { prompt?: unknown } } | undefined;
    this.#update({
      sessionUpdate: "user_message",
      messageId: "u1",
      content: first?.params?.prompt,
    });
    for (const answer of waiting) answer();
  }

  connect(): Channel {
    const queue: Uint8Array[] = [];
    let wake: (() => void) | undefined;
    let closed = false;
    const tell = (reply: unknown) => {
      queue.push(new TextEncoder().encode(`${JSON.stringify(reply)}\n`));
      wake?.();
    };
    const hear = ({ op, from = 1, before = 1, acp }: Said) => {
      if (op === "subscribe") {
        tell({ op: "hello", acp: { protocol: 2, sdk: "" }, session: "s1" });
        for (const entry of this.#log.slice(from - 1)) tell({ op: "entry", ...entry });
        tell({ op: "caught_up", last: this.#log.length });
        this.#clients.add(tell);
      } else if (op === "earlier") {
        tell({ op: "earlier", entries: this.#log.slice(0, before - 1), more: false });
      } else if (acp?.method === "initialize") {
        tell({ op: "acp", acp: { jsonrpc: "2.0", id: acp.id, result: { capabilities: {} } } });
      } else if (acp?.method === "session/prompt" && !this.deaf) {
        this.#entry(acp);
        this.#waiting.push(() =>
          tell({ op: "acp", acp: { jsonrpc: "2.0", id: acp.id, result: { messageId: "u1" } } }),
        );
      }
    };
    return {
      async send(message) {
        hear(JSON.parse(new TextDecoder().decode(message)) as Said);
      },
      async recv() {
        while (queue.length === 0 && !closed)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        return closed ? undefined : queue.shift();
      },
      close: () => {
        closed = true;
        this.#clients.delete(tell);
        wake?.();
      },
    };
  }
}

/**
 * `fixture-switch` gives the conversation's place to another view and
 * `fixture-return` opens it again from its saved copy; `fixture-deaf` has the
 * host receive no prompt, and `fixture-take` the agent take one in.
 */
export const Switching: StoryObj = {
  render: () => {
    const frame = framed({ shown: "s-wait" });
    inWindow(frame, SHOWN, "Fix the expired login token", ({ center }) => {
      const host = new Host();
      const unsettled = new UnsettledPrompts();
      const drafts = new PromptDrafts();
      let saved: (() => ConversationReplay) | undefined;
      let close = () => {};
      const open = async () => {
        const copy = saved?.();
        const connection = await sessionChat(host.connect(), undefined, {
          history: (read) => {
            saved = read;
          },
          ...(copy ? { resume: copy } : {}),
        });
        const chat = document.createElement("adroit-chat");
        chat.connection = {
          ...connection,
          prompt: unsettled.keep("m", "s", connection.prompt, connection.position),
        };
        center.replaceChildren(chat);
        close = () => connection.close();
        await unsettled.restore("m", "s", showsAgain(chat, connection), chat, drafts);
        await connection.replayed();
        frame.element.dataset.opened = "true";
      };
      window.addEventListener("fixture-deaf", () => {
        host.deaf = true;
      });
      window.addEventListener("fixture-take", () => host.take());
      window.addEventListener("fixture-switch", () => {
        close();
        frame.element.dataset.opened = "false";
        center.replaceChildren("Another session");
      });
      window.addEventListener("fixture-return", () => void open());
      void open();
      return { close() {} };
    });
    return frame.element;
  },
};
