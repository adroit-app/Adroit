import type {
  ChatClient,
  RequestPermissionRequest,
  RequestPermissionResponse,
  UpdateSessionNotification,
} from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { type Channel, sessionChat } from "./session.ts";

/** A session stream whose host's side the test plays. */
class FakeStream implements Channel {
  readonly sent: unknown[] = [];
  /** The size of each message sent. */
  readonly sizes: number[] = [];
  #incoming: Array<Uint8Array | undefined> = [];
  #waiting: Array<(message: Uint8Array | undefined) => void> = [];
  #partial = "";
  closed = false;

  async send(message: Uint8Array): Promise<void> {
    this.sizes.push(message.length);
    // Yields as a link's send does, so lines sent at once could mix.
    await Promise.resolve();
    this.#partial += new TextDecoder().decode(message);
    let at = this.#partial.indexOf("\n");
    while (at >= 0) {
      this.sent.push(JSON.parse(this.#partial.slice(0, at)));
      this.#partial = this.#partial.slice(at + 1);
      at = this.#partial.indexOf("\n");
    }
  }

  recv(): Promise<Uint8Array | undefined> {
    if (this.#incoming.length > 0) return Promise.resolve(this.#incoming.shift());
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  close(): void {
    this.closed = true;
  }

  /** The host sends `text` as one message. */
  raw(text: string | undefined): void {
    const message = text === undefined ? undefined : new TextEncoder().encode(text);
    const waiting = this.#waiting.shift();
    if (waiting) waiting(message);
    else this.#incoming.push(message);
  }

  /** The host sends each reply as a line of its own message. */
  reply(...replies: unknown[]): void {
    for (const reply of replies) this.raw(`${JSON.stringify(reply)}\n`);
  }

  /** The requests sent with `op: "acp"`. */
  acp(): Array<Record<string, unknown>> {
    return this.sent
      .filter((m) => (m as { op: string }).op === "acp")
      .map((m) => (m as { acp: Record<string, unknown> }).acp);
  }
}

const hello = { op: "hello", acp: { protocol: 2, sdk: "5.6.1" }, session: "s1" };
const initialized = (capabilities: unknown = {}) => ({
  op: "acp",
  acp: { jsonrpc: "2.0", id: "adroit-initialize", result: { protocolVersion: 2, capabilities } },
});
const update = (seq: number, text: string) => ({
  op: "entry",
  seq,
  at: 0,
  acp: {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  },
});
const ask = (seq: number, id: string) => ({
  op: "entry",
  seq,
  at: 0,
  acp: {
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: { sessionId: "s1", title: id, options: [] },
  },
});
const answered = (seq: number, id: string) => ({
  op: "entry",
  seq,
  at: 0,
  acp: { jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } },
});

/** A chat that records what it is told, and answers each question `answer`. */
function recorder(answer: RequestPermissionResponse = { outcome: { outcome: "cancelled" } }) {
  const said: string[] = [];
  const asked: RequestPermissionRequest[] = [];
  const closed: Array<string | null> = [];
  const client: ChatClient = {
    sessionUpdate(notification: UpdateSessionNotification) {
      const update = notification.update as { sessionUpdate: string; content?: { text?: string } };
      if (update.sessionUpdate === "agent_message_chunk") said.push(update.content?.text ?? "");
    },
    async requestPermission(request) {
      asked.push(request);
      return answer;
    },
    async createElicitation() {
      return { action: "cancel" } as never;
    },
    closed(error) {
      closed.push(error);
    },
  };
  return { client, said, asked, closed };
}

async function opened(stream: FakeStream, capabilities: unknown = {}) {
  const chat = sessionChat(stream);
  stream.reply(hello);
  while (!stream.acp().some((m) => m.method === "initialize")) await settle();
  stream.reply(initialized(capabilities));
  return chat;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("sessionChat", () => {
  it("subscribes from the start and opens the session the host holds", async () => {
    const stream = new FakeStream();

    const chat = await opened(stream, { session: { prompt: { image: {} } } });

    expect(stream.sent[0]).toEqual({ op: "subscribe", from: 1 });
    expect(chat.sessionId).toBe("s1");
    expect(chat.promptCapabilities).toEqual({ image: true });
  });

  it("replays the log through the chat, however the lines were cut", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client, said } = recorder();
    chat.connect(client);

    const lines = `${JSON.stringify(update(1, "one"))}\n${JSON.stringify(update(2, "two"))}\n`;
    stream.raw(lines.slice(0, 10));
    stream.raw(lines.slice(10, 70));
    stream.raw(lines.slice(70));
    stream.reply({ op: "caught_up", last: 2 }, update(3, "three"));
    await settle();

    expect(said).toEqual(["one", "two", "three"]);
  });

  it("asks only what no one has answered, once the log is caught up", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const answer: RequestPermissionResponse = {
      outcome: { outcome: "selected", optionId: "allow" },
    };
    const { client, asked } = recorder(answer);
    chat.connect(client);

    stream.reply(ask(1, "p1"), answered(2, "p1"), ask(3, "p2"));
    await settle();
    expect(asked).toEqual([]);
    stream.reply({ op: "caught_up", last: 3 });
    await settle();

    expect(asked.map((r) => r.title)).toEqual(["p2"]);
    expect(stream.acp()).toContainEqual({ jsonrpc: "2.0", id: "p2", result: answer });
  });

  it("asks what the agent asks once caught up at once", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client, asked } = recorder();
    chat.connect(client);
    stream.reply({ op: "caught_up", last: 0 });

    stream.reply(ask(1, "p1"));
    await settle();

    expect(asked).toHaveLength(1);
  });

  it("asks a question again under an id the agent used before, once that was answered", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client, asked } = recorder();
    chat.connect(client);
    stream.reply({ op: "caught_up", last: 0 });

    stream.reply(ask(1, "p1"));
    await settle();
    stream.reply(answered(2, "p1"), ask(3, "p1"));
    await settle();

    expect(asked).toHaveLength(2);
  });

  it("never answers a question with the answer to an earlier one under the same id", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const answers: Array<(response: RequestPermissionResponse) => void> = [];
    const { client } = recorder();
    chat.connect({
      ...client,
      requestPermission: () => new Promise((resolve) => answers.push(resolve)),
    });
    stream.reply({ op: "caught_up", last: 0 });
    stream.reply(ask(1, "p1"));
    await settle();
    stream.reply(answered(2, "p1"), ask(3, "p1"));
    await settle();

    const allow = { outcome: { outcome: "selected", optionId: "allow" } } as const;
    answers[0]?.(allow);
    await settle();
    expect(stream.acp().filter((m) => m.id === "p1")).toEqual([]);

    answers[1]?.(allow);
    await settle();
    expect(stream.acp().filter((m) => m.id === "p1")).toEqual([
      { jsonrpc: "2.0", id: "p1", result: allow },
    ]);
  });

  it("sends a line longer than a link message in pieces, never mixed with another", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const text = "x".repeat(17 << 20);

    void chat.prompt({ prompt: [{ type: "text", text }], idempotencyKey: "k1" });
    await chat.cancel();
    await settle();

    expect(Math.max(...stream.sizes)).toBeLessThanOrEqual(16 << 20);
    const [prompt, cancel] = stream.acp().slice(-2);
    expect(prompt).toMatchObject({ method: "session/prompt", params: { prompt: [{ text }] } });
    expect(cancel).toMatchObject({ method: "session/cancel" });
  });

  it("once closed, gives the stream up and tells the chat nothing more", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client, said, closed } = recorder();
    chat.connect(client);

    chat.close();
    stream.reply(update(1, "late"));
    stream.raw(undefined);
    await settle();

    expect(stream.closed).toBe(true);
    expect(said).toEqual([]);
    expect(closed).toEqual([]);
  });

  it("resolves a prompt with the agent's answer to it alone", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    const prompt = chat.prompt({ prompt: [{ type: "text", text: "hi" }], idempotencyKey: "k1" });
    await settle();
    const request = stream.acp().find((m) => m.method === "session/prompt");
    stream.reply({
      op: "acp",
      acp: { jsonrpc: "2.0", id: request?.id, result: { messageId: "m1" } },
    });

    expect(request?.params).toEqual({
      sessionId: "s1",
      prompt: [{ type: "text", text: "hi" }],
      idempotencyKey: "k1",
    });
    await expect(prompt).resolves.toEqual({ messageId: "m1" });
  });

  it("rejects a prompt the agent refused with its error", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    const prompt = chat.prompt({ prompt: [], idempotencyKey: "k1" });
    await settle();
    const request = stream.acp().find((m) => m.method === "session/prompt");
    stream.reply({
      op: "acp",
      acp: { jsonrpc: "2.0", id: request?.id, error: { code: -32602, message: "no" } },
    });

    await expect(prompt).rejects.toMatchObject({ code: -32602, message: "no" });
  });

  it("tells the chat the session closed when the stream ends", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client, closed } = recorder();
    chat.connect(client);

    stream.raw(undefined);
    await settle();

    expect(closed).toEqual([null]);
  });

  it("asks the agent to cancel the session's work", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    await chat.cancel();

    expect(stream.acp()).toContainEqual({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "s1" },
    });
  });
});
