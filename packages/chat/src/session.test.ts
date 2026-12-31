import type {
  ChatClient,
  RequestPermissionRequest,
  RequestPermissionResponse,
  UpdateSessionNotification,
} from "@adroit-app/chat-core";
import { ChatController } from "@adroit-app/chat-core";
import { assert, describe, expect, it } from "vitest";
import headings from "../../../crates/session-host/tests/peer-headings.json";
import type { ConversationReplay } from "./replay.ts";
import { type Blobs, type Channel, resumeRefused, sessionChat, unanswered } from "./session.ts";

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

const entry = (seq: number, acp: Record<string, unknown>) => ({
  op: "entry",
  seq,
  at: 0,
  acp: { jsonrpc: "2.0", ...acp },
});
const sentPrompt = (seq: number, key: string, text: string) =>
  entry(seq, {
    id: seq,
    method: "session/prompt",
    params: { sessionId: "s1", idempotencyKey: key, prompt: [{ type: "text", text }] },
  });
const userMessage = (seq: number, text: string) =>
  entry(seq, {
    method: "session/update",
    params: {
      sessionId: "s1",
      update: {
        sessionUpdate: "user_message",
        messageId: `m${seq}`,
        content: [{ type: "text", text }],
      },
    },
  });
const cancelled = (seq: number) =>
  entry(seq, { method: "session/cancel", params: { sessionId: "s1" } });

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

async function opened(stream: FakeStream, capabilities: unknown = {}, blobs?: Blobs) {
  const chat = sessionChat(stream, blobs);
  stream.reply(hello);
  while (!stream.acp().some((m) => m.method === "initialize")) await settle();
  stream.reply(initialized(capabilities));
  return chat;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("waits for a completion's log entries to reach the chat before marking them displayed", async () => {
  const stream = new FakeStream();
  const chat = await opened(stream);
  const { client, said } = recorder();
  chat.connect(client);
  let displayed = false;
  const ready = chat.displayed(2).then(() => {
    displayed = true;
  });
  stream.reply(update(1, "one"));
  await settle();
  expect(displayed).toBe(false);
  stream.reply(update(2, "two"));
  await ready;
  expect(said).toHaveLength(2);
  chat.close();
});

describe("sessionChat", () => {
  it("keeps an asynchronous form answerable after the turn finishes and sends its structured answer", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const controller = new ChatController(chat);
    const params = {
      mode: "form",
      sessionId: "s1",
      message: "Choose a branch",
      requestedSchema: {
        type: "object",
        properties: { branch: { type: "string" } },
        required: ["branch"],
      },
    };
    stream.reply(
      { op: "caught_up", last: 0 },
      {
        op: "entry",
        seq: 0,
        at: 0,
        acp: {
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "state_update", state: "running" } },
        },
      },
      {
        op: "entry",
        seq: 1,
        at: 0,
        acp: { jsonrpc: "2.0", id: "form-1", method: "elicitation/create", params },
      },
      {
        op: "entry",
        seq: 2,
        at: 0,
        acp: {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "s1",
            update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
          },
        },
      },
    );
    await settle();
    expect(controller.state.entries.find((one) => one.kind === "turn")).toMatchObject({
      outcome: "ended",
      stopReason: "end_turn",
    });
    const entry = controller.state.entries.find((one) => one.kind === "ask");
    expect(entry).toMatchObject({ ask: { type: "elicitation", request: params }, answer: null });
    assert(entry);
    controller.answerElicitation(entry.id, { action: "accept", content: { branch: "feature" } });
    await settle();
    expect(stream.acp()).toContainEqual({
      jsonrpc: "2.0",
      id: "form-1",
      result: { action: "accept", content: { branch: "feature" } },
    });
    controller.dispose();
    chat.close();
  });

  it("subscribes from the start and opens the session the host holds", async () => {
    const stream = new FakeStream();

    const chat = await opened(stream, { session: { prompt: { image: {} } } });

    expect(stream.sent).toContainEqual({ op: "subscribe", from: 1 });
    expect(chat.sessionId).toBe("s1");
    expect(chat.promptCapabilities).toEqual({ image: true });
    expect(chat.nativeTui).toBe(false);
  });

  it("offers native takeover only when the adapter advertises its supported version", async () => {
    for (const capability of [undefined, 0, 1, 2, true]) {
      const stream = new FakeStream();
      const opening = sessionChat(stream);
      stream.reply({ op: "hello", acp: { protocol: 2, sdk: "test" }, session: "s1" });
      while (!stream.acp().some((message) => message.method === "initialize")) await settle();
      stream.reply({
        op: "acp",
        acp: {
          jsonrpc: "2.0",
          id: "adroit-initialize",
          result: {
            protocolVersion: 2,
            _meta: { acpAdapter: { tui: capability } },
          },
        },
      });
      const chat = await opening;
      expect(chat.nativeTui).toBe(capability === 1);
      chat.close();
    }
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

  it("tells a chat that connects late the logged updates in one run, so it draws them once", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    stream.reply(update(1, "one"), update(2, "two"), update(3, "three"));
    stream.reply({ op: "caught_up", last: 3 });
    await settle();

    const { client, said } = recorder();
    let toldInFirstRun: string[] | undefined;
    const sessionUpdate = client.sessionUpdate.bind(client);
    client.sessionUpdate = (notification) => {
      sessionUpdate(notification);
      if (toldInFirstRun === undefined) {
        toldInFirstRun = [];
        queueMicrotask(() => toldInFirstRun?.push(...said));
      }
    };
    chat.connect(client);
    await settle();

    expect(toldInFirstRun).toEqual(["one", "two", "three"]);
  });

  it("keeps the log's order for updates that arrive while earlier ones are told", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    stream.reply(update(1, "one"));
    await settle();
    const { client, said } = recorder();
    chat.connect(client);
    stream.reply(update(2, "two"));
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

  it("withdraws a question from the chat once another client answered it", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const signals: AbortSignal[] = [];
    const { client } = recorder();
    chat.connect({
      ...client,
      requestPermission: (_request, signal) => {
        if (signal) signals.push(signal);
        return new Promise(() => {});
      },
    });
    stream.reply({ op: "caught_up", last: 0 });
    stream.reply(ask(1, "p1"));
    await settle();
    expect(signals.map((s) => s.aborted)).toEqual([false]);

    stream.reply(answered(2, "p1"));
    await settle();

    expect(signals.map((s) => s.aborted)).toEqual([true]);
  });

  it("answers nothing for a question withdrawn as the chat goes", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client } = recorder();
    chat.connect({
      ...client,
      requestPermission: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        ),
    });
    stream.reply({ op: "caught_up", last: 0 });
    stream.reply(ask(1, "p1"));
    await settle();

    chat.connect({ ...client, requestPermission: () => new Promise(() => {}) });
    await settle();

    expect(stream.acp().filter((m) => m.id === "p1")).toEqual([]);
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

  it("tells a prompt left unanswered when the stream ended from one the agent refused", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    const refused = chat
      .prompt({ prompt: [], idempotencyKey: "k1" })
      .catch((error: unknown) => error);
    await settle();
    const request = stream.acp().find((m) => m.method === "session/prompt");
    stream.reply({
      op: "acp",
      acp: { jsonrpc: "2.0", id: request?.id, error: { code: -32603, message: "agent broke" } },
    });
    const lost = chat.prompt({ prompt: [], idempotencyKey: "k2" }).catch((error: unknown) => error);
    await settle();
    stream.raw(undefined);

    const refusal = await refused;
    const loss = await lost;
    expect(unanswered(refusal)).toBe(false);
    expect(unanswered(loss)).toBe(true);
    expect(unanswered(new Error("the link failed"))).toBe(true);
  });

  it("tells, once caught up, what became of a prompt sent under a key", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    const waiting = chat.fate("k1");
    const lost = chat.fate("k2");
    stream.reply(sentPrompt(1, "k1", "hi"), { op: "caught_up", last: 1 });

    await expect(waiting).resolves.toBe("waiting");
    await expect(lost).resolves.toBe("lost");
  });

  it("tells a prompt the conversation shows apart from one the agent has yet to take in", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    stream.reply(
      userMessage(1, "again"),
      sentPrompt(2, "k1", "hi"),
      sentPrompt(3, "k2", "again"),
      userMessage(4, "hi"),
      { op: "caught_up", last: 4 },
    );

    await expect(chat.fate("k1")).resolves.toBe("told");
    await expect(chat.fate("k2")).resolves.toBe("waiting");
  });

  it("takes no prompt for another that says the same beside other images", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const shot = (name: string) => [
      { type: "resource_link", name, uri: `file:///blobs/${name}`, mimeType: "image/png" },
    ];
    const sends = (seq: number, key: string, prompt: unknown) =>
      entry(seq, {
        id: seq,
        method: "session/prompt",
        params: { sessionId: "s1", idempotencyKey: key, prompt },
      });

    stream.reply(
      sends(1, "a", shot("a")),
      sends(2, "b", shot("b")),
      entry(3, {
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "user_message", messageId: "m1", content: shot("a") },
        },
      }),
      { op: "caught_up", last: 3 },
    );

    await expect(chat.fate("a")).resolves.toBe("told");
    await expect(chat.fate("b")).resolves.toBe("waiting");
  });

  it("tells a prompt still queued as waiting, though one that says the same was taken in", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    stream.reply(
      sentPrompt(1, "first", "go on"),
      sentPrompt(2, "second", "go on"),
      userMessage(3, "go on"),
      entry(4, {
        method: "_acp-adapter/queue/changed",
        params: {
          sessionId: "s1",
          prompts: [{ promptId: "p2", prompt: [{ type: "text", text: "go on" }] }],
        },
      }),
      { op: "caught_up", last: 4 },
    );

    await expect(chat.fate("second")).resolves.toBe("waiting");
  });

  it("tells a prompt a cancel dropped before the agent took it in as lost", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    stream.reply(
      sentPrompt(1, "taken", "one"),
      userMessage(2, "one"),
      sentPrompt(3, "dropped", "two"),
      cancelled(4),
      sentPrompt(5, "after", "three"),
      { op: "caught_up", last: 5 },
    );

    await expect(chat.fate("taken")).resolves.toBe("told");
    await expect(chat.fate("dropped")).resolves.toBe("lost");
    await expect(chat.fate("after")).resolves.toBe("waiting");
  });

  it("tells a cancelled prompt as lost, though one that says the same was taken in", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    stream.reply(
      sentPrompt(1, "first", "go on"),
      sentPrompt(2, "second", "go on"),
      userMessage(3, "go on"),
      cancelled(4),
      sentPrompt(5, "third", "go on"),
      userMessage(6, "go on"),
      { op: "caught_up", last: 6 },
    );

    await expect(chat.fate("first")).resolves.toBe("told");
    await expect(chat.fate("second")).resolves.toBe("lost");
    await expect(chat.fate("third")).resolves.toBe("told");
  });

  it("places a prompt behind those that say the same and were not taken in", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const says = (text: string) => [{ type: "text" as const, text }];

    stream.reply(
      sentPrompt(1, "taken", "one"),
      userMessage(2, "one"),
      sentPrompt(3, "dropped", "go on"),
      cancelled(4),
      sentPrompt(5, "another client's", "go on"),
      sentPrompt(6, "held", "go on"),
      update(7, "x"),
      { op: "caught_up", last: 7 },
    );
    await chat.replayed();

    expect(chat.position(says("go on"))).toBe(4);
    expect(chat.position(says("one"))).toBe(7);
    expect(chat.position(says("new"))).toBe(7);
  });

  it("tells a prompt held by an agent since started anew as lost, not to be run unasked", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    stream.reply(
      sentPrompt(1, "held", "later"),
      userMessage(2, "older"),
      entry(3, {
        method: "session/update",
        params: { sessionId: "s1", update: { sessionUpdate: "replay_complete" } },
      }),
      sentPrompt(4, "since", "now"),
      { op: "caught_up", last: 4 },
    );

    await expect(chat.fate("held")).resolves.toBe("lost");
    await expect(chat.fate("since")).resolves.toBe("waiting");
  });

  it("cannot tell a prompt's fate once the log has let go of where it may be", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);

    const asked = chat.fate("k1");
    const later = chat.fate("k1", 39);
    stream.reply({ op: "truncated", first: 40 }, update(40, "x"), { op: "caught_up", last: 40 });
    while (!stream.sent.some((m) => (m as { op: string }).op === "earlier")) await settle();
    stream.reply({ op: "earlier", entries: [], more: false });

    await expect(asked).rejects.toThrow();
    await expect(later).resolves.toBe("lost");
  });

  it("leaves a prompt sent once the stream was given up unanswered", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    chat.close();

    const error = await chat.prompt({ prompt: [], idempotencyKey: "k1" }).catch((e: unknown) => e);

    expect(unanswered(error)).toBe(true);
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

/** A session's images on the machine, kept in memory. */
class FakeBlobs implements Blobs {
  readonly stored = new Map<string, { mimeType: string; bytes: Uint8Array }>();

  async put(mimeType: string, bytes: Uint8Array): Promise<{ name: string; uri: string }> {
    const name = `n${this.stored.size}.png`;
    this.stored.set(name, { mimeType, bytes });
    return { name, uri: `file:///state/sessions/s1.blobs/${name}` };
  }

  nameOf(uri: string): string | undefined {
    const marker = "file:///state/sessions/s1.blobs/";
    return uri.startsWith(marker) ? uri.slice(marker.length) : undefined;
  }

  /** The most reads that ran at once. */
  mostAtOnce = 0;
  #reading = 0;

  async get(name: string): Promise<{ mimeType: string; bytes: Uint8Array }> {
    this.#reading += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.#reading);
    await settle();
    this.#reading -= 1;
    const stored = this.stored.get(name);
    if (!stored) throw new Error(`no image ${name}`);
    return stored;
  }
}

const userSaid = (seq: number, content: unknown) => ({
  op: "entry",
  seq,
  at: 0,
  acp: {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s1", update: { sessionUpdate: "user_message_chunk", content } },
  },
});

/** A chat that records every update's content, in the order it is told them. */
function contents() {
  const told: unknown[] = [];
  const { client } = recorder();
  return {
    told,
    client: {
      ...client,
      sessionUpdate(notification: UpdateSessionNotification) {
        told.push((notification.update as { content?: unknown }).content);
      },
    },
  };
}

describe("a session's images", () => {
  it("are stored on the machine before a prompt, which links to them", async () => {
    const stream = new FakeStream();
    const blobs = new FakeBlobs();
    const chat = await opened(stream, {}, blobs);

    void chat.prompt({
      prompt: [
        { type: "text", text: "look" },
        { type: "image", mimeType: "image/png", data: btoa("abc") },
      ],
      idempotencyKey: "k1",
    });
    while (!stream.acp().some((m) => m.method === "session/prompt")) await settle();

    expect(stream.acp().find((m) => m.method === "session/prompt")?.params).toMatchObject({
      prompt: [
        { type: "text", text: "look" },
        {
          type: "resource_link",
          name: "n0.png",
          uri: "file:///state/sessions/s1.blobs/n0.png",
          mimeType: "image/png",
          size: 3,
        },
      ],
    });
    expect(new TextDecoder().decode(blobs.stored.get("n0.png")?.bytes)).toBe("abc");
  });

  it("are shown as the images they are, in the order the log has them", async () => {
    const stream = new FakeStream();
    const blobs = new FakeBlobs();
    await blobs.put("image/png", new TextEncoder().encode("abc"));
    const chat = await opened(stream, {}, blobs);
    const { client, told } = contents();
    chat.connect(client);

    const uri = "file:///state/sessions/s1.blobs/n0.png";
    stream.reply(
      userSaid(1, { type: "resource_link", name: "n0.png", uri, mimeType: "image/png" }),
      update(2, "seen"),
    );
    while (told.length < 2) await settle();

    expect(told).toEqual([
      { type: "image", mimeType: "image/png", data: btoa("abc"), uri },
      { type: "text", text: "seen" },
    ]);
  });

  it("are read a few at a time when a chat is told a logged conversation", async () => {
    const stream = new FakeStream();
    const blobs = new FakeBlobs();
    const links = [];
    for (let i = 0; i < 12; i++) {
      const { uri } = await blobs.put("image/png", new TextEncoder().encode(`image ${i}`));
      links.push({ type: "resource_link", name: `n${i}.png`, uri, mimeType: "image/png" });
    }
    const chat = await opened(stream, {}, blobs);
    stream.reply(...links.map((link, i) => userSaid(i + 1, link)));
    stream.reply({ op: "caught_up", last: links.length });
    await settle();
    const { client, told } = contents();
    chat.connect(client);
    while (told.length < links.length) await settle();

    // Each read holds a stream of the link, which allows only so many open at once.
    expect(blobs.mostAtOnce).toBeGreaterThan(1);
    expect(blobs.mostAtOnce).toBeLessThanOrEqual(4);
    expect(told).toEqual(
      links.map((link, i) => ({
        type: "image",
        mimeType: "image/png",
        data: btoa(`image ${i}`),
        uri: link.uri,
      })),
    );
  });

  it("hold back nothing the log has before them while they are read", async () => {
    const stream = new FakeStream();
    const blobs = new FakeBlobs();
    const { uri } = await blobs.put("image/png", new TextEncoder().encode("abc"));
    blobs.get = () => new Promise(() => {});
    const chat = await opened(stream, {}, blobs);
    stream.reply(
      update(1, "before"),
      userSaid(2, { type: "resource_link", name: "n0.png", uri, mimeType: "image/png" }),
    );
    stream.reply({ op: "caught_up", last: 2 });
    await settle();
    const { client, told } = contents();
    chat.connect(client);
    await settle();

    expect(told).toEqual([{ type: "text", text: "before" }]);
  });

  it("leave a link to anything else, or to an image that cannot be read, as it is", async () => {
    const stream = new FakeStream();
    const chat = await opened(stream, {}, new FakeBlobs());
    const { client, told } = contents();
    chat.connect(client);

    const elsewhere = { type: "resource_link", name: "x.png", uri: "file:///work/x.png" };
    const gone = {
      type: "resource_link",
      name: "n9.png",
      uri: "file:///state/sessions/s1.blobs/n9.png",
    };
    stream.reply(userSaid(1, elsewhere), userSaid(2, gone));
    while (told.length < 2) await settle();

    expect(told).toEqual([elsewhere, gone]);
  });
});

describe("the order the chat is told things in", () => {
  it("asks a question only after the updates the log has before it", async () => {
    const stream = new FakeStream();
    const blobs = new FakeBlobs();
    await blobs.put("image/png", new TextEncoder().encode("abc"));
    const chat = await opened(stream, {}, blobs);
    const told: string[] = [];
    const { client } = recorder();
    chat.connect({
      ...client,
      sessionUpdate() {
        told.push("update");
      },
      async requestPermission() {
        told.push("ask");
        return { outcome: { outcome: "cancelled" } };
      },
    });

    const uri = "file:///state/sessions/s1.blobs/n0.png";
    stream.reply(userSaid(1, { type: "resource_link", name: "n0.png", uri }), ask(2, "p1"), {
      op: "caught_up",
      last: 2,
    });
    while (told.length < 2) await settle();

    expect(told).toEqual(["update", "ask"]);
  });
});

it("replays a stopped conversation without asking stale permissions or accepting prompts", async () => {
  const stream = new FakeStream();
  const opening = sessionChat(stream);
  stream.reply({ ...hello, read_only: true }, update(1, "remembered"), ask(2, "old"), {
    op: "caught_up",
    last: 2,
  });
  while (!stream.acp().some((message) => message.method === "initialize")) await settle();
  stream.reply(initialized());
  const chat = await opening;
  const recorded = recorder();
  chat.connect(recorded.client);
  await settle();
  expect(recorded.said).toEqual(["remembered"]);
  expect(recorded.asked).toEqual([]);
  expect(chat.readOnly).toBe(true);
  await expect(
    chat.prompt({ prompt: [{ type: "text", text: "hello" }], idempotencyKey: "x" }),
  ).rejects.toThrow("stopped");
  expect(stream.acp().filter((message) => message.method === "session/prompt")).toEqual([]);
  chat.close();
});

it("finishes the activity of a stopped replay after its saved running update", async () => {
  const stream = new FakeStream();
  const opening = sessionChat(stream);
  stream.reply(
    { ...hello, read_only: true },
    {
      op: "entry",
      seq: 1,
      at: 0,
      acp: {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "state_update", state: "running" },
        },
      },
    },
    { op: "caught_up", last: 1 },
  );
  while (!stream.acp().some((message) => message.method === "initialize")) await settle();
  stream.reply(initialized());
  const chat = await opening;
  const controller = new ChatController(chat);
  await settle();
  expect(controller.state.activity).not.toBe("running");
  controller.dispose();
  chat.close();
});

it.each([false, true])(
  "withdraws a cancelled question without replying or replaying it (successor: %s)",
  async (successor) => {
    const stream = new FakeStream();
    const chat = await opened(stream);
    const { client } = recorder();
    let aborted = false;
    let resolve: (response: RequestPermissionResponse) => void = () => {};
    let asked = 0;
    const connected: ChatClient = {
      ...client,
      requestPermission: (_request, signal) => {
        asked++;
        signal?.addEventListener("abort", () => {
          aborted = true;
        });
        return new Promise((done) => {
          resolve = done;
        });
      },
    };
    chat.connect(connected);
    stream.reply({ op: "caught_up", last: 0 }, ask(1, "cancel-me"));
    await settle();
    const cancel = {
      jsonrpc: "2.0",
      method: "$/cancel_request",
      params: { requestId: "cancel-me" },
    };
    stream.reply({
      op: "entry",
      seq: 2,
      at: 0,
      acp: successor
        ? { jsonrpc: "2.0", method: "proxy/successor", params: { protocolVersion: 2, ...cancel } }
        : cancel,
    });
    await settle();
    expect(aborted).toBe(true);
    resolve({ outcome: { outcome: "selected", optionId: "allow" } });
    await settle();
    expect(stream.acp().some((one) => one.id === "cancel-me")).toBe(false);
    chat.connect(connected);
    await settle();
    expect(asked).toBe(1);
    chat.close();
  },
);

/** A session whose agent says `capabilities` of acp-adapter's own. */
async function telling(
  stream: FakeStream,
  capabilities: Record<string, unknown>,
  readOnly = false,
) {
  const opening = sessionChat(stream);
  stream.reply({ ...hello, read_only: readOnly });
  while (!stream.acp().some((m) => m.method === "initialize")) await settle();
  stream.reply({
    op: "acp",
    acp: {
      jsonrpc: "2.0",
      id: "adroit-initialize",
      result: { protocolVersion: 2, _meta: { acpAdapter: capabilities } },
    },
  });
  return opening;
}

describe("what fills the context window", () => {
  const told = (stream: FakeStream, contextBreakdown: unknown, readOnly = false) =>
    telling(stream, { contextBreakdown }, readOnly);

  it("is read from the agent that said it tells", async () => {
    const stream = new FakeStream();
    const chat = await told(stream, 1);
    const reading = chat.readContext?.();
    while (!stream.acp().some((m) => m.method === "_acp-adapter/session/context")) await settle();
    const asked = stream.acp().find((m) => m.method === "_acp-adapter/session/context");
    expect(asked?.params).toEqual({ sessionId: "s1" });
    const breakdown = {
      used: 30,
      size: 100,
      parts: [
        { name: "Messages", tokens: 30, kind: "used" },
        { name: "Free space", tokens: 70, kind: "free" },
      ],
    };
    stream.reply({ op: "acp", acp: { jsonrpc: "2.0", id: asked?.id, result: breakdown } });
    expect(await reading).toEqual(breakdown);
  });

  it("is not offered for an agent that did not say it tells", async () => {
    for (const capability of [undefined, 0, 2, true]) {
      const chat = await told(new FakeStream(), capability);
      expect(chat.readContext).toBeUndefined();
    }
  });

  it("is not offered for a stopped session, which has no agent to ask", async () => {
    const chat = await told(new FakeStream(), 1, true);
    expect(chat.readContext).toBeUndefined();
  });
});

describe("the session's settings", () => {
  const model = (currentValue: string) => ({
    type: "select",
    configId: "model",
    name: "Model",
    currentValue,
    options: [
      { value: "opus", name: "Opus" },
      { value: "sonnet", name: "Sonnet" },
    ],
  });
  /** A chat over a session whose agent offers a model, and what it asked the agent to set. */
  async function running(stream: FakeStream) {
    const controller = new ChatController(await telling(stream, {}));
    stream.reply(
      entry(1, {
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "config_option_update", configOptions: [model("opus")] },
        },
      }),
      { op: "caught_up", last: 1 },
    );
    await expect.poll(() => controller.state.configOptions).toEqual([model("opus")]);
    return controller;
  }
  async function changeAsked(stream: FakeStream) {
    const method = "session/set_config_option";
    while (!stream.acp().some((m) => m.method === method)) await settle();
    return stream.acp().find((m) => m.method === method);
  }

  it("are changed through the agent and shown as it answers them", async () => {
    const stream = new FakeStream();
    const controller = await running(stream);

    controller.setConfigOption("model", "sonnet");

    const asked = await changeAsked(stream);
    expect(asked?.params).toEqual({
      sessionId: "s1",
      configId: "model",
      type: "id",
      value: "sonnet",
    });
    stream.reply({
      op: "acp",
      acp: { jsonrpc: "2.0", id: asked?.id, result: { configOptions: [model("sonnet")] } },
    });
    await expect.poll(() => controller.state.configOptions).toEqual([model("sonnet")]);
  });

  it("stay as they were when the agent refuses, saying why", async () => {
    const stream = new FakeStream();
    const controller = await running(stream);

    controller.setConfigOption("model", "sonnet");

    const asked = await changeAsked(stream);
    stream.reply({
      op: "acp",
      acp: { jsonrpc: "2.0", id: asked?.id, error: { code: -32602, message: "not on this plan" } },
    });
    await expect
      .poll(() => controller.state.configError?.error.summary)
      .toContain("not on this plan");
    expect(controller.state.configOptions).toEqual([model("opus")]);
  });

  it("send a switch as a boolean", async () => {
    const stream = new FakeStream();
    const chat = await telling(stream, {});

    void chat.setConfigOption?.("thinking", false);

    expect((await changeAsked(stream))?.params).toEqual({
      sessionId: "s1",
      configId: "thinking",
      type: "boolean",
      value: false,
    });
  });

  it("are not offered to change in a stopped session, which has no agent to ask", async () => {
    expect((await telling(new FakeStream(), {}, true)).setConfigOption).toBeUndefined();
  });
});

describe("prompts sent during a turn", () => {
  const delivering = { now: "now", next: "next" };
  const adapter = (seq: number, method: string, params: unknown) => ({
    op: "entry",
    seq,
    at: 0,
    acp: { jsonrpc: "2.0", method, params },
  });
  /** A session whose agent speaks acp-adapter's queue and delivers as `delivering`. */
  async function queued(stream: FakeStream) {
    const chat = sessionChat(stream);
    stream.reply(hello);
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply({
      op: "acp",
      acp: {
        jsonrpc: "2.0",
        id: "adroit-initialize",
        result: {
          protocolVersion: 2,
          capabilities: {},
          _meta: { acpAdapter: { delivery: delivering } },
        },
      },
    });
    return chat;
  }
  const prompts = (stream: FakeStream) => stream.acp().filter((m) => m.method === "session/prompt");

  it("offers the deliveries acp-adapter said it honours", async () => {
    const chat = await queued(stream());
    expect(chat.abilities).toEqual({ withdraw: true, delivery: delivering });
  });

  it("offers no delivery to an agent without acp-adapter", async () => {
    const chat = await opened(new FakeStream());
    expect(chat.abilities?.delivery).toBeUndefined();
    expect(chat.deliver).toBeUndefined();
  });

  it("asks acp-adapter to deliver a prompt as the chat asks", async () => {
    const s = stream();
    const chat = await queued(s);
    void chat.prompt({
      prompt: [{ type: "text", text: "hi" }],
      idempotencyKey: "k1",
      delivery: "next",
    });
    while (prompts(s).length === 0) await settle();
    expect(prompts(s)[0]?.params).toMatchObject({
      idempotencyKey: "k1",
      _meta: { acpAdapter: { delivery: "next" } },
    });
  });

  it("tells the chat how each of its queued prompts is delivered, by its key", async () => {
    const s = stream();
    const chat = await queued(s);
    const told: unknown[] = [];
    chat.connect({ ...recorder().client, queueChanged: (queue) => told.push(queue) });
    void chat.prompt({
      prompt: [{ type: "text", text: "hi" }],
      idempotencyKey: "k1",
      delivery: "next",
    });
    while (prompts(s).length === 0) await settle();
    s.reply(
      adapter(1, "_acp-adapter/queue/changed", {
        sessionId: "s1",
        prompts: [{ promptId: "p1", prompt: [{ type: "text", text: "hi" }], delivery: "next" }],
      }),
    );
    await settle();
    expect(told.at(-1)).toEqual([{ idempotencyKey: "k1", delivery: "next" }]);
  });

  it("tells the chat what the agent is doing, one that connects later the latest", async () => {
    const s = stream();
    const chat = await queued(s);
    const thinking = (tokens: number) => ({ type: "thinking", startedAt: 1000, tokens });
    const doing = (activity: unknown) =>
      s.reply({
        op: "acp",
        acp: {
          jsonrpc: "2.0",
          method: "_acp-adapter/session/activity",
          params: { sessionId: "s1", activity },
        },
      });
    const first: unknown[] = [];
    chat.connect({ ...recorder().client, activityChanged: (activity) => first.push(activity) });
    doing(thinking(50));
    doing(thinking(100));
    await settle();
    expect(first).toEqual([thinking(50), thinking(100)]);

    const second: unknown[] = [];
    chat.connect({ ...recorder().client, activityChanged: (activity) => second.push(activity) });
    await settle();
    expect(second).toEqual([thinking(100)]);

    doing(null);
    await settle();
    expect(second).toEqual([thinking(100), null]);

    const third: unknown[] = [];
    chat.connect({ ...recorder().client, activityChanged: (activity) => third.push(activity) });
    await settle();
    expect(third).toEqual([]);
  });

  it("shows what the agent is doing in a chat opened in the middle of it", async () => {
    const s = stream();
    const chat = await queued(s);
    const thinking = { type: "thinking", startedAt: 1000, tokens: 50 };
    s.reply(
      entry(1, {
        method: "session/update",
        params: { sessionId: "s1", update: { sessionUpdate: "state_update", state: "running" } },
      }),
    );
    s.reply({ op: "caught_up", last: 1 });
    s.reply({
      op: "acp",
      acp: {
        jsonrpc: "2.0",
        method: "_acp-adapter/session/activity",
        params: { sessionId: "s1", activity: thinking },
      },
    });
    await settle();

    const controller = new ChatController(chat);
    await settle();

    expect(controller.state?.doing).toEqual(thinking);
  });

  it("changes and withdraws a queued prompt through acp-adapter's queue", async () => {
    const s = stream();
    const chat = await queued(s);
    chat.connect(recorder().client);
    void chat.prompt({
      prompt: [{ type: "text", text: "hi" }],
      idempotencyKey: "k1",
      delivery: "next",
    });
    while (prompts(s).length === 0) await settle();
    s.reply(
      adapter(1, "_acp-adapter/queue/changed", {
        sessionId: "s1",
        prompts: [{ promptId: "p1", prompt: [{ type: "text", text: "hi" }], delivery: "next" }],
      }),
    );
    await settle();
    const delivered = chat.deliver?.("k1", "now");
    while (!s.acp().some((m) => m.method === "_acp-adapter/queue/deliver")) await settle();
    const asked = s.acp().find((m) => m.method === "_acp-adapter/queue/deliver");
    expect(asked?.params).toEqual({ sessionId: "s1", promptId: "p1", delivery: "now" });
    s.reply({ op: "acp", acp: { jsonrpc: "2.0", id: asked?.id, result: { status: "changed" } } });
    expect(await delivered).toBe("changed");
    const withdrawn = chat.withdraw?.("k1");
    while (!s.acp().some((m) => m.method === "_acp-adapter/queue/remove")) await settle();
    const removing = s.acp().find((m) => m.method === "_acp-adapter/queue/remove");
    expect(removing?.params).toEqual({ sessionId: "s1", promptId: "p1" });
    s.reply({ op: "acp", acp: { jsonrpc: "2.0", id: removing?.id, result: { removed: true } } });
    expect(await withdrawn).toBe(true);
  });

  it("sends a prompt again under its first key, known to the chat by its new one", async () => {
    const s = stream();
    const chat = await queued(s);
    const told: unknown[] = [];
    chat.connect({ ...recorder().client, queueChanged: (queue) => told.push(queue) });
    s.reply(
      adapter(1, "_acp-adapter/queue/changed", {
        sessionId: "s1",
        prompts: [{ promptId: "p1", prompt: [{ type: "text", text: "hi" }], delivery: "next" }],
      }),
    );
    await settle();

    void chat.prompt({
      prompt: [{ type: "text", text: "hi" }],
      idempotencyKey: "new",
      sentAs: "first",
    });
    while (prompts(s).length === 0) await settle();

    expect(prompts(s)[0]?.params).toMatchObject({ idempotencyKey: "first" });
    expect(told.at(-1)).toEqual([{ idempotencyKey: "new", delivery: "next" }]);
    void chat.withdraw?.("new");
    while (!s.acp().some((m) => m.method === "_acp-adapter/queue/remove")) await settle();
    expect(s.acp().find((m) => m.method === "_acp-adapter/queue/remove")?.params).toEqual({
      sessionId: "s1",
      promptId: "p1",
    });
  });

  it("finds no queued prompt the queue has not listed", async () => {
    const chat = await queued(stream());
    expect(await chat.deliver?.("unknown", "now")).toBe("absent");
    expect(await chat.withdraw?.("unknown")).toBe(false);
  });

  function stream() {
    return new FakeStream();
  }
});

it("exposes saved history only after a complete replay and never includes old questions", async () => {
  const readers: Array<() => import("./replay.ts").ConversationReplay> = [];
  const stream = new FakeStream();
  const opening = sessionChat(stream, undefined, { history: (read) => readers.push(read) });
  stream.reply(hello);
  while (!stream.acp().some((message) => message.method === "initialize")) await settle();
  stream.reply(initialized());
  const chat = await opening;
  stream.reply(update(1, "Saved"), ask(2, "private-question"));
  await settle();
  expect(readers).toHaveLength(0);
  let replayed = false;
  const ready = chat.replayed().then(() => {
    replayed = true;
  });
  await settle();
  expect(replayed).toBe(false);
  stream.reply({ op: "caught_up", last: 2 });
  await ready;
  expect(readers).toHaveLength(1);
  const first = readers[0];
  assert(first);
  expect(first()).toEqual({
    sessionId: "s1",
    through: 2,
    stopped: false,
    updates: [update(1, "Saved").acp.params],
    seqs: [1],
  });
  stream.reply(update(3, " latest"));
  await settle();
  expect(first().updates).toHaveLength(2);
  expect(first().through).toBe(3);
  expect((first as (max?: number) => import("./replay.ts").ConversationReplay)(1).updates).toEqual([
    update(3, " latest").acp.params,
  ]);
  chat.close();
});

it("rejects an unfinished replay if the stream ends instead of waiting for a cached sequence", async () => {
  const stream = new FakeStream();
  const chat = await opened(stream);
  const waiting = chat.replayed();
  stream.raw(undefined);
  await expect(waiting).rejects.toThrow("replay");
});

it("gets initialization before subscribing so a large replay cannot queue it behind history", async () => {
  const stream = new FakeStream();
  const opening = sessionChat(stream);
  await settle();
  expect(stream.acp()[0]?.method).toBe("initialize");
  stream.reply(initialized());
  await settle();
  expect(stream.sent).toContainEqual({ op: "subscribe", from: 1 });
  stream.reply(hello, update(1, "First history message"));
  const chat = await opening;
  let caughtUp = false;
  const replayed = chat.replayed().then(() => {
    caughtUp = true;
  });
  await settle();
  expect(caughtUp).toBe(false);
  stream.reply({ op: "caught_up", last: 1 });
  await replayed;
  chat.close();
});

describe("resuming from a saved copy of the conversation", () => {
  const said = (text: string): UpdateSessionNotification =>
    update(0, text).acp.params as UpdateSessionNotification;
  const saved = { sessionId: "s1", through: 4, stopped: false, updates: [said("old")] };

  async function resumed(stream: FakeStream, copy = saved) {
    const histories: Array<() => unknown> = [];
    const chat = sessionChat(stream, undefined, {
      resume: copy,
      history: (read) => histories.push(read),
    });
    stream.reply(hello);
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply(initialized());
    while (!stream.sent.some((m) => (m as { op: string }).op === "subscribe")) await settle();
    return { chat, histories };
  }

  it("asks only for what came after the copy and tells the chat the copy first", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    while (!stream.sent.some((m) => (m as { op: string }).op === "subscribe")) await settle();
    stream.reply(update(5, "new"), { op: "caught_up", last: 5 });
    const connection = await chat;
    const { client, said: told } = recorder();
    connection.connect(client);
    await connection.replayed();

    expect(stream.sent).toContainEqual({ op: "subscribe", from: 5 });
    expect(told).toEqual(["old", "new"]);
  });

  it("keeps saving the copy and what came after it together", async () => {
    const stream = new FakeStream();
    const { chat, histories } = await resumed(stream);
    stream.reply(update(5, "new"), { op: "caught_up", last: 5 });
    await chat;

    const latest = histories.at(-1)?.() as { through: number; updates: unknown[] };
    expect(latest.through).toBe(5);
    expect(latest.updates).toHaveLength(2);
  });

  it("puts a question still open from before the copy to the chat", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply(ask(3, "q"), { op: "caught_up", last: 4 });
    const connection = await chat;
    const { client, asked } = recorder();
    connection.connect(client);
    await connection.replayed();

    expect(asked.map((one) => (one as { title?: string }).title)).toEqual(["q"]);
  });

  const asksEarlier = (stream: FakeStream) =>
    stream.sent.filter((m) => (m as { op: string }).op === "earlier");

  it("reads the log back from the copy to tell the fate of a prompt sent before it", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply({ op: "caught_up", last: 4 });
    const connection = await chat;

    const waiting = connection.fate("k", 1);
    while (asksEarlier(stream).length === 0) await settle();
    expect(asksEarlier(stream)).toEqual([expect.objectContaining({ before: 5 })]);
    stream.reply({ op: "earlier", entries: [update(4, "old")], more: true });
    while (asksEarlier(stream).length === 1) await settle();
    expect(asksEarlier(stream)[1]).toMatchObject({ before: 4 });
    stream.reply({
      op: "earlier",
      entries: [update(2, "older"), sentPrompt(3, "k", "hi")],
      more: true,
    });

    await expect(waiting).resolves.toBe("waiting");
    expect(asksEarlier(stream)).toHaveLength(2);
  });

  it("tells of a cancel that comes while the log is read back", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply({ op: "caught_up", last: 4 });
    const connection = await chat;

    const fate = connection.fate("k", 2);
    while (asksEarlier(stream).length === 0) await settle();
    stream.reply(cancelled(5), {
      op: "earlier",
      entries: [sentPrompt(3, "k", "hi"), update(4, "old")],
      more: true,
    });

    await expect(fate).resolves.toBe("lost");
  });

  it("tells a prompt the log never held as lost, though it goes on from a copy", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply({ op: "caught_up", last: 4 });
    const connection = await chat;

    await expect(connection.fate("k", 4)).resolves.toBe("lost");
    const older = connection.fate("k", 3);
    while (asksEarlier(stream).length === 0) await settle();
    stream.reply({ op: "earlier", entries: [update(4, "old")], more: true });
    await expect(older).resolves.toBe("lost");
  });

  it("cannot tell a prompt's fate when the log let go of it before the copy", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply({ op: "caught_up", last: 4 });
    const connection = await chat;

    const asked = connection.fate("k");
    while (asksEarlier(stream).length === 0) await settle();
    stream.reply({ op: "earlier", entries: [update(4, "old")], more: false });
    while (asksEarlier(stream).length === 1) await settle();
    stream.reply({ op: "earlier", entries: [], more: false });

    await expect(asked).rejects.toThrow();
  });

  it("keeps what a fate reads apart from the history the chat asks for at once", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream, { ...saved, seqs: [4] } as typeof saved);
    stream.reply({ op: "caught_up", last: 4 });
    const connection = await chat;

    const history = connection.earlier?.();
    const fate = connection.fate("k", 2);
    while (asksEarlier(stream).length < 2) await settle();
    stream.reply(
      { op: "earlier", entries: [update(1, "first")], more: false },
      { op: "earlier", entries: [sentPrompt(3, "k", "hi"), update(4, "old")], more: true },
    );

    await expect(fate).resolves.toBe("waiting");
    expect((await history)?.updates).toHaveLength(1);
  });

  it.each([
    [
      "the host no longer holds what follows the copy",
      [{ op: "truncated", first: 9 }, update(9, "x"), { op: "caught_up", last: 9 }],
    ],
    ["the host's log is behind the copy", [{ op: "caught_up", last: 2 }]],
  ])("is refused when %s", async (_, replies) => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream);
    stream.reply(...replies);

    const error = await chat.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(resumeRefused(error)).toBe(true);
    expect(stream.closed).toBe(true);
  });

  it("is refused when the copy is of another session", async () => {
    const stream = new FakeStream();
    const { chat } = await resumed(stream, { ...saved, sessionId: "other" });
    stream.reply({ op: "caught_up", last: 4 });

    const error = await chat.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(resumeRefused(error)).toBe(true);
  });
});

describe("history older than what the chat was told", () => {
  const said = (text: string): UpdateSessionNotification =>
    update(0, text).acp.params as UpdateSessionNotification;

  async function resumedFrom(stream: FakeStream, copy: ConversationReplay) {
    const histories: Array<() => ConversationReplay> = [];
    const chat = sessionChat(stream, undefined, {
      resume: copy,
      history: (read) => histories.push(read),
    });
    stream.reply(hello);
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply(initialized());
    while (!stream.sent.some((m) => (m as { op: string }).op === "subscribe")) await settle();
    stream.reply({ op: "caught_up", last: copy.through });
    return { connection: await chat, histories };
  }

  const earlierAsked = (stream: FakeStream) =>
    stream.sent.filter((m) => (m as { op: string }).op === "earlier");

  it("is asked of the host from before the oldest update held, and told in log order", async () => {
    const stream = new FakeStream();
    const { connection } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("eight"), said("nine")],
      seqs: [8, 9],
    });

    const asked = connection.earlier?.();
    while (earlierAsked(stream).length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [update(5, "five").acp, ask(6, "q").acp, update(7, "seven").acp].map((acp, at) => ({
        seq: 5 + at,
        at: 0,
        acp,
      })),
      more: true,
    });
    const told = await asked;

    expect(earlierAsked(stream)[0]).toMatchObject({ op: "earlier", before: 8 });
    expect(told?.more).toBe(true);
    expect(
      told?.updates.map((one) => (one.update as { content: { text: string } }).content.text),
    ).toEqual(["five", "seven"]);
  });

  it("goes on from the oldest entry the last answer held", async () => {
    const stream = new FakeStream();
    const { connection } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("nine")],
      seqs: [9],
    });
    const first = connection.earlier?.();
    while (earlierAsked(stream).length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [{ ...update(7, "seven") }].map(({ seq, at, acp }) => ({ seq, at, acp })),
      more: true,
    });
    await first;

    const second = connection.earlier?.();
    while (earlierAsked(stream).length < 2) await settle();
    stream.reply({ op: "earlier", entries: [], more: false });

    expect(earlierAsked(stream)[1]).toMatchObject({ before: 7 });
    expect(await second).toEqual({ updates: [], more: false });
  });

  it("asks again past a run that holds no update", async () => {
    const stream = new FakeStream();
    const { connection } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("nine")],
      seqs: [9],
    });
    const told = connection.earlier?.();
    while (earlierAsked(stream).length === 0) await settle();
    stream.reply({ op: "earlier", entries: [{ seq: 8, at: 0, acp: ask(8, "q").acp }], more: true });
    while (earlierAsked(stream).length < 2) await settle();
    stream.reply({
      op: "earlier",
      entries: [{ seq: 4, at: 0, acp: update(4, "four").acp }],
      more: false,
    });

    expect(earlierAsked(stream)[1]).toMatchObject({ before: 8 });
    expect((await told)?.updates).toHaveLength(1);
    expect((await told)?.more).toBe(false);
  });

  it("is told without the marker that ends a replay", async () => {
    const stream = new FakeStream();
    const { connection } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("nine")],
      seqs: [9],
    });
    const told = connection.earlier?.();
    while (earlierAsked(stream).length === 0) await settle();
    const complete = {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "replay_complete" } },
    };
    stream.reply({
      op: "earlier",
      entries: [
        { seq: 3, at: 0, acp: complete },
        { seq: 4, at: 0, acp: update(4, "four").acp },
      ],
      more: false,
    });

    expect((await told)?.updates.map((one) => one.update.sessionUpdate)).toEqual([
      "agent_message_chunk",
    ]);
  });

  it("is told to a chat that connects later, and kept with the saved copy", async () => {
    const stream = new FakeStream();
    const { connection, histories } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("nine")],
      seqs: [9],
    });
    const told = connection.earlier?.();
    while (earlierAsked(stream).length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [{ seq: 4, at: 0, acp: update(4, "four").acp }],
      more: false,
    });
    await told;

    const { client, said: heard } = recorder();
    connection.connect(client);
    await connection.replayed();
    expect(heard).toEqual(["four", "nine"]);
    expect(histories.at(-1)?.().seqs).toEqual([4, 9]);
  });

  it("is nothing when the saved copy does not say where its updates lie in the log", async () => {
    const stream = new FakeStream();
    const { connection } = await resumedFrom(stream, {
      sessionId: "s1",
      through: 9,
      stopped: false,
      updates: [said("nine")],
    });

    expect(await connection.earlier?.()).toEqual({ updates: [], more: false });
    expect(earlierAsked(stream)).toEqual([]);
  });

  it("is nothing when the whole log was told from its first entry", async () => {
    const stream = new FakeStream();
    const connection = await opened(stream);
    stream.reply(update(1, "one"), { op: "caught_up", last: 1 });
    await connection.replayed();

    expect(await connection.earlier?.()).toEqual({ updates: [], more: false });
    expect(earlierAsked(stream)).toEqual([]);
  });
});

describe("opening a long conversation at its end", () => {
  const status = (last: number) => ({ op: "status", waiting: false, last, standing: true });
  const options = (seq: number, value: string) => ({
    seq,
    at: 0,
    acp: {
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s1",
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [
            { type: "select", id: "model", name: "Model", currentValue: value, options: [] },
          ],
        },
      },
    },
  });
  const asked = (stream: FakeStream, op: string) =>
    stream.sent.filter((m) => (m as { op: string }).op === op);
  const copy = (through: number): ConversationReplay => ({
    sessionId: "s1",
    through,
    stopped: false,
    updates: [update(through, "saved").acp.params as UpdateSessionNotification],
    seqs: [through],
  });

  async function subscribed(stream: FakeStream, said: unknown, resume?: ConversationReplay) {
    const histories: Array<() => ConversationReplay> = [];
    const chat = sessionChat(stream, undefined, {
      history: (read) => histories.push(read),
      ...(resume ? { resume } : {}),
    });
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply(said, initialized(), hello);
    while (asked(stream, "subscribe").length === 0) await settle();
    return { chat, histories };
  }

  it("asks for the latest entries alone, and for what stands from before them", async () => {
    const stream = new FakeStream();
    await subscribed(stream, status(1000));

    expect(asked(stream, "subscribe")).toEqual([{ op: "subscribe", from: 801 }]);
    expect(asked(stream, "standing")).toEqual([{ op: "standing", before: 801 }]);
  });

  it("tells messages between sessions live, read back, in what stands and in a saved copy", async () => {
    const sent = (seq: number, fields: object) =>
      entry(seq, {
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "tool_call_update", toolCallId: `t${seq}`, ...fields },
        },
      });
    const call = {
      name: "mcp__adroit__send",
      title: "mcp__adroit__send",
      rawInput: { to: "efgh", body: "Hello" },
    };
    const told = (update: unknown) =>
      (update as { _meta?: { adroitChat?: { message?: { text: string } } } })._meta?.adroitChat
        ?.message?.text;
    const stream = new FakeStream();
    const histories: Array<() => ConversationReplay> = [];
    const saved = userMessage(900, `${headings.message}Saved`).acp as unknown as {
      params: UpdateSessionNotification;
    };
    const opening = sessionChat(stream, undefined, {
      history: (read) => histories.push(read),
      peer: (named) => ({ id: "s2", code: named, name: null }),
      resume: { ...copy(900), updates: [saved.params] },
    });
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply(status(901), initialized(), hello);
    while (asked(stream, "subscribe").length === 0) await settle();
    stream.reply(
      { op: "standing", entries: [sent(3, call)] },
      userMessage(901, `${headings.parent}Live`),
      { op: "caught_up", last: 901 },
    );
    const connection = await opening;
    const seen: Array<string | undefined> = [];
    connection.connect({
      ...recorder().client,
      sessionUpdate: ({ update }) => seen.push(told(update)),
    });
    await connection.replayed();
    expect(seen).toEqual(["Hello", "Saved", "Live"]);

    const reading = connection.earlier?.();
    while (asked(stream, "earlier").length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [userMessage(1, `${headings.notice}News`), sent(2, call)],
      more: false,
    });
    const earlier = await reading;
    expect(earlier?.updates.map(({ update }) => told(update))).toEqual(["News", "Hello"]);
    expect(
      histories
        .at(-1)?.()
        .updates.map(({ update }) => told(update)),
    ).toEqual(["News", "Hello", "Saved", "Live"]);
  });

  it("asks for the whole of a short conversation", async () => {
    const stream = new FakeStream();
    await subscribed(stream, status(200));

    expect(asked(stream, "subscribe")).toEqual([{ op: "subscribe", from: 1 }]);
    expect(asked(stream, "standing")).toEqual([]);
  });

  it("asks a host that cannot tell what stands for the whole conversation", async () => {
    const stream = new FakeStream();
    await subscribed(stream, { op: "status", waiting: false, last: 1000 });

    expect(asked(stream, "subscribe")).toEqual([{ op: "subscribe", from: 1 }]);
    expect(asked(stream, "standing")).toEqual([]);
  });

  it("shows what stands with the latest entries, and older history once it is asked for", async () => {
    const stream = new FakeStream();
    const { chat, histories } = await subscribed(stream, status(1000));
    stream.reply({ op: "standing", entries: [options(3, "opus")] }, update(1000, "end"), {
      op: "caught_up",
      last: 1000,
    });
    const connection = await chat;
    const controller = new ChatController(connection);
    await connection.replayed();
    const texts = () =>
      controller.state.entries.flatMap((entry) =>
        entry.kind === "agent" ? [JSON.stringify(entry)] : [],
      );

    expect(controller.state.configOptions).toMatchObject([{ currentValue: "opus" }]);
    expect(controller.state.earlier?.status).toBe("more");
    expect(texts().join()).toContain("end");
    expect(asked(stream, "earlier")).toEqual([]);
    expect(histories.at(-1)?.().seqs).toEqual([1000]);

    const loading = controller.loadEarlier();
    while (asked(stream, "earlier").length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [options(3, "opus"), update(4, "older ")].map(({ seq, at, acp }) => ({
        seq,
        at,
        acp,
      })),
      more: false,
    });
    await loading;

    expect(asked(stream, "earlier")).toMatchObject([{ before: 801 }]);
    expect(texts().join()).toMatch(/older .*end/);
    expect(controller.state.configOptions).toMatchObject([{ currentValue: "opus" }]);
    expect(controller.state.earlier?.status).toBe("start");
  });

  it("goes on from a saved copy the host logged little after, told what stands from before it", async () => {
    const stream = new FakeStream();
    const { chat } = await subscribed(stream, status(1000), copy(800));
    stream.reply(
      { op: "standing", entries: [options(3, "opus")] },
      { op: "caught_up", last: 1000 },
    );
    const connection = await chat;
    const { client, said } = recorder();
    connection.connect(client);
    await connection.replayed();

    expect(asked(stream, "subscribe")).toEqual([{ op: "subscribe", from: 801 }]);
    expect(asked(stream, "standing")).toEqual([{ op: "standing", before: 800 }]);
    expect(said).toContain("saved");
  });

  it("refuses an empty saved copy of another conversation", async () => {
    const stream = new FakeStream();
    const { chat } = await subscribed(stream, status(1), {
      sessionId: "another",
      through: 0,
      stopped: false,
      updates: [],
      seqs: [],
    });
    stream.reply(update(1, "one"), { op: "caught_up", last: 1 });

    expect(resumeRefused(await chat.catch((error: unknown) => error))).toBe(true);
  });

  it("leaves a saved copy aside when the host logged far more since", async () => {
    const stream = new FakeStream();
    const { chat, histories } = await subscribed(stream, status(1000), copy(799));
    stream.reply(update(1000, "end"), { op: "caught_up", last: 1000 });
    const connection = await chat;
    const { client, said } = recorder();
    connection.connect(client);
    await connection.replayed();

    expect(asked(stream, "subscribe")).toEqual([{ op: "subscribe", from: 801 }]);
    expect(said).toEqual(["end"]);
    expect(histories.at(-1)?.().seqs).toEqual([1000]);
  });

  it("tells a chat that connects later what stands after the history read back", async () => {
    const stream = new FakeStream();
    const { chat } = await subscribed(stream, status(1000));
    stream.reply(
      { op: "standing", entries: [options(700, "new")] },
      { op: "caught_up", last: 1000 },
    );
    const connection = await chat;
    const reading = connection.earlier?.();
    while (asked(stream, "earlier").length === 0) await settle();
    stream.reply({ op: "earlier", entries: [options(601, "old")], more: true });
    await reading;
    const controller = new ChatController(connection);
    await connection.replayed();

    expect(controller.state.configOptions).toMatchObject([{ currentValue: "new" }]);
  });

  it("shows a turn and a tool begun before the history read back above it", async () => {
    const stream = new FakeStream();
    const { chat } = await subscribed(stream, status(1000));
    const said = (seq: number, told: object) => ({
      seq,
      at: 0,
      acp: {
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1", update: told },
      },
    });
    const begun = [
      said(500, { sessionUpdate: "state_update", state: "running" }),
      said(501, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress" }),
    ];
    stream.reply({ op: "standing", entries: begun }, update(1000, "end"), {
      op: "caught_up",
      last: 1000,
    });
    const connection = await chat;
    const controller = new ChatController(connection);
    await connection.replayed();
    const kinds = (of: ChatController) => of.state.entries.map((entry) => entry.kind);
    const read = async (entries: unknown[], more: boolean) => {
      const before = asked(stream, "earlier").length;
      const loading = controller.loadEarlier();
      while (asked(stream, "earlier").length === before) await settle();
      stream.reply({ op: "earlier", entries, more });
      await loading;
    };

    await read([update(700, "middle ")], true);
    const later = new ChatController(connection);
    await connection.replayed();
    await settle();
    expect(kinds(controller)).toEqual(["turn", "tool", "agent"]);
    expect(kinds(later)).toEqual(["turn", "tool", "agent"]);

    await read([update(499, "before"), ...begun], false);
    expect(kinds(controller)).toEqual(["agent", "turn", "tool"]);
  });

  it("tells what a tool still running put out once when its start is read back", async () => {
    const stream = new FakeStream();
    const { chat } = await subscribed(stream, status(1000));
    const tool = (seq: number, said: object) => ({
      seq,
      at: 0,
      acp: {
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1", update: { toolCallId: "c1", ...said } },
      },
    });
    const text = { type: "content", content: { type: "text", text: "out" } };
    const begun = [
      tool(700, { sessionUpdate: "tool_call_update", title: "Run tests", status: "in_progress" }),
      tool(701, { sessionUpdate: "tool_call_content_chunk", content: text }),
    ];
    stream.reply(
      { op: "standing", entries: begun },
      { ...tool(900, { sessionUpdate: "tool_call_update", status: "completed" }), op: "entry" },
      { op: "caught_up", last: 1000 },
    );
    const controller = new ChatController(await chat);
    const shown = () => controller.state.entries.filter((entry) => entry.kind === "tool");
    await settle();
    expect(shown()).toMatchObject([{ title: "Run tests", status: "completed", content: [text] }]);

    const loading = controller.loadEarlier();
    while (asked(stream, "earlier").length === 0) await settle();
    stream.reply({ op: "earlier", entries: begun, more: true });
    await loading;

    expect(shown()).toMatchObject([{ title: "Run tests", status: "completed", content: [text] }]);
  });

  it("tells the output of a terminal still running once, however the chat reaches it", async () => {
    const stream = new FakeStream();
    const { chat, histories } = await subscribed(stream, status(1000));
    const told = (seq: number, said: object) => ({
      seq,
      at: 0,
      acp: {
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1", update: { terminalId: "t1", ...said } },
      },
    });
    const terminal = [
      told(700, { sessionUpdate: "terminal_update", command: "serve" }),
      told(701, { sessionUpdate: "terminal_output_chunk", data: btoa("one\n") }),
      told(702, { sessionUpdate: "terminal_output_chunk", data: btoa("two\n") }),
    ];
    stream.reply(
      { op: "standing", entries: terminal },
      {
        ...told(900, { sessionUpdate: "terminal_output_chunk", data: btoa("three\n") }),
        op: "entry",
      },
      { op: "caught_up", last: 1000 },
    );
    const connection = await chat;
    const controller = new ChatController(connection);
    await connection.replayed();
    const output = (of: ChatController) => of.state.terminals.t1?.output;
    expect(output(controller)).toBe("one\ntwo\nthree\n");

    const loading = controller.loadEarlier();
    while (asked(stream, "earlier").length === 0) await settle();
    stream.reply({
      op: "earlier",
      entries: [update(699, "older"), ...terminal],
      more: true,
    });
    await loading;
    const later = new ChatController(connection);
    await connection.replayed();
    await settle();

    expect(output(controller)).toBe("one\ntwo\nthree\n");
    expect(output(later)).toBe("one\ntwo\nthree\n");
    expect(histories.at(-1)?.().seqs).toEqual([699, 700, 701, 702, 900]);
  });
});

describe("the saved copy of a conversation", () => {
  it("says where each update lies in the log", async () => {
    const stream = new FakeStream();
    const histories: Array<() => ConversationReplay> = [];
    const chat = sessionChat(stream, undefined, { history: (read) => histories.push(read) });
    stream.reply(hello);
    while (!stream.acp().some((m) => m.method === "initialize")) await settle();
    stream.reply(initialized(), update(1, "one"), ask(2, "q"), update(3, "three"), {
      op: "caught_up",
      last: 3,
    });
    await (await chat).replayed();

    expect(histories.at(-1)?.().seqs).toEqual([1, 3]);
  });
});

describe("the agent's MCP servers", () => {
  it("are read and changed through the agent that said it manages them", async () => {
    const stream = new FakeStream();
    const chat = await telling(stream, { mcp: 1 });
    const answered = async (method: string, result: unknown) => {
      while (!stream.acp().some((m) => m.method === method)) await settle();
      const asked = stream.acp().find((m) => m.method === method);
      stream.reply({ op: "acp", acp: { jsonrpc: "2.0", id: asked?.id, result } });
      return asked?.params;
    };
    const servers = [{ name: "docs", status: "needs_sign_in", actions: ["sign_in"] }];
    const listing = chat.mcp?.list();
    expect(await answered("_acp-adapter/session/mcp", { servers })).toEqual({ sessionId: "s1" });
    expect(await listing).toEqual(servers);
    const changing = chat.mcp?.change("docs", {
      action: "finish_sign_in",
      callbackUrl: "http://localhost/?code=c",
    });
    expect(await answered("_acp-adapter/session/mcp/change", {})).toEqual({
      sessionId: "s1",
      server: "docs",
      action: "finish_sign_in",
      callbackUrl: "http://localhost/?code=c",
    });
    expect(await changing).toEqual({});
  });

  it("are not offered for another agent, nor for a stopped session", async () => {
    expect((await telling(new FakeStream(), {})).mcp).toBeUndefined();
    expect((await telling(new FakeStream(), { mcp: 1 }, true)).mcp).toBeUndefined();
  });
});
