import {
  type ChatClient,
  type ChatConnection,
  type ChatState,
  initialState,
  type ToolEntry,
} from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { ConversationWatch, conversationDigest, type Digest } from "./digest.ts";

const text = (text: string) => ({ type: "text" as const, text });
function tool(id: string, title: string): ToolEntry {
  return {
    kind: "tool",
    id,
    title,
    name: null,
    toolKind: "execute",
    status: "in_progress",
    content: [],
    locations: [],
    rawInput: null,
    rawOutput: null,
  };
}
function state(change: Partial<ChatState>): ChatState {
  return { ...initialState("main"), ...change };
}

describe("a conversation's digest for the details", () => {
  it("names the model chosen and how full the context is", () => {
    const digest = conversationDigest(
      state({
        configOptions: [
          {
            type: "select",
            configId: "model",
            name: "Model",
            category: "model",
            currentValue: "opus",
            options: [
              { value: "sonnet", name: "Sonnet" },
              { value: "opus", name: "Opus" },
            ],
          },
        ],
        context: { used: 50_000, size: 200_000, cost: { amount: 1.5, currency: "USD" } },
      }),
    );
    expect(digest.model).toBe("Opus");
    expect(digest.context).toEqual({ used: 50_000, size: 200_000, share: 0.25, cost: "$1.50" });
  });
  it("has no model or context the agent never reported", () => {
    const digest = conversationDigest(state({}));
    expect(digest.model).toBeNull();
    expect(digest.context).toBeNull();
    expect(digest.waiting).toBeNull();
  });
  it("lists the prompts sent, in order, by their text", () => {
    const digest = conversationDigest(
      state({
        entries: [
          { kind: "user", id: "u1", content: [text("最初の依頼\n詳しく")] },
          { kind: "agent", id: "a1", content: [text("done")] },
          { kind: "user", id: "u2", content: [text("second")] },
        ],
      }),
    );
    expect(digest.prompts).toEqual([
      { id: "u1", text: "最初の依頼\n詳しく" },
      { id: "u2", text: "second" },
    ]);
  });
  it("gathers each link once, from both sides, without trailing punctuation", () => {
    const digest = conversationDigest(
      state({
        entries: [
          {
            kind: "user",
            id: "u1",
            content: [text("see https://example.com/a, and (https://example.com/b).")],
          },
          {
            kind: "agent",
            id: "a1",
            content: [
              text("again https://example.com/a"),
              { type: "resource_link", name: "spec", uri: "https://example.com/spec" },
            ],
          },
          { kind: "thought", id: "t1", content: [text("https://example.com/private-thought")] },
        ],
      }),
    );
    expect(digest.links).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/spec",
    ]);
  });
  it("gathers the images shown in the conversation", () => {
    const digest = conversationDigest(
      state({
        entries: [
          {
            kind: "user",
            id: "u1",
            content: [{ type: "image", mimeType: "image/png", data: "AAA" }],
          },
          { kind: "agent", id: "a1", content: [text("no image")] },
        ],
      }),
    );
    expect(digest.images).toEqual([{ id: "u1", mimeType: "image/png", data: "AAA" }]);
  });
  it("names the subagents and what they are doing", () => {
    const digest = conversationDigest(
      state({
        subagents: {
          sub1: {
            sessionId: "sub1",
            title: "Explore the tests",
            description: null,
            entries: [],
            terminals: {},
            activity: "running",
          },
          sub2: {
            sessionId: "sub2",
            title: null,
            description: "Review",
            entries: [],
            terminals: {},
            activity: "idle",
          },
        },
      }),
    );
    expect(digest.subagents).toEqual([
      { id: "sub1", title: "Explore the tests", working: true },
      { id: "sub2", title: "Review", working: false },
    ]);
  });
  it("names the background work by what it refers to", () => {
    const digest = conversationDigest(
      state({
        entries: [tool("call1", "npm run dev")],
        terminals: {
          term1: { id: "term1", command: "cargo watch", output: "", exitStatus: null },
        },
        subagents: {
          sub1: {
            sessionId: "sub1",
            title: "Explore",
            description: null,
            entries: [],
            terminals: {},
            activity: "running",
          },
        },
        background: [
          { type: "tool_call", toolCallId: "call1" },
          { type: "terminal", terminalId: "term1" },
          { type: "subagent", sessionId: "sub1" },
          { type: "terminal", terminalId: "unknown" },
        ],
      }),
    );
    expect(digest.background).toEqual([
      { kind: "tool_call", title: "npm run dev" },
      { kind: "terminal", title: "cargo watch" },
      { kind: "subagent", title: "Explore" },
      { kind: "terminal", title: "unknown" },
    ]);
  });
  it("says what the agent waits on while a question is unanswered", () => {
    const waiting = conversationDigest(
      state({
        entries: [
          {
            kind: "ask",
            id: "ask1",
            ask: {
              type: "permission",
              request: {
                sessionId: "main",
                title: "rm -rf build",
                options: [],
              },
            },
            answer: null,
          },
        ],
      }),
    );
    expect(waiting.waiting).toBe("Permission for rm -rf build");
    const answered = conversationDigest(
      state({
        entries: [
          {
            kind: "ask",
            id: "ask1",
            ask: {
              type: "elicitation",
              request: {
                sessionId: "main",
                mode: "form",
                message: "Which branch?",
                requestedSchema: { type: "object", properties: {} },
              },
            },
            answer: { type: "withdrawn" },
          },
        ],
      }),
    );
    expect(answered.waiting).toBeNull();
  });
  it("keeps waiting on an earlier question when a later one is answered", () => {
    const ask = (id: string, title: string, answered: boolean) => ({
      kind: "ask" as const,
      id,
      ask: {
        type: "permission" as const,
        request: { sessionId: "main", title, options: [] },
      },
      answer: answered ? { type: "withdrawn" as const } : null,
    });
    const digest = conversationDigest(
      state({ entries: [ask("a", "first", false), ask("b", "second", true)] }),
    );
    expect(digest.waiting).toBe("Permission for first");
  });
  it("gathers the images a tool returned", () => {
    const shot: ToolEntry = {
      ...tool("call1", "screenshot"),
      content: [
        { type: "content", content: { type: "image", mimeType: "image/png", data: "BBB" } },
      ],
    };
    expect(conversationDigest(state({ entries: [shot] })).images).toEqual([
      { id: "call1", mimeType: "image/png", data: "BBB" },
    ]);
  });
});

describe("watching a conversation through the Chat's connection", () => {
  function fakeConnection() {
    let client: ChatClient | undefined;
    const connection: ChatConnection = {
      sessionId: "main",
      prompt: async () => ({ stopReason: "end_turn", messageId: "m" }),
      cancel: async () => {},
      connect(given) {
        client = given;
        return () => {
          client = undefined;
        };
      },
    };
    return { connection, client: () => client as ChatClient };
  }
  const chatClient = (seen: string[]): ChatClient => ({
    sessionUpdate: (notification) => seen.push(notification.update.sessionUpdate),
    requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    createElicitation: async () => ({ action: "cancel" }),
  });
  it("passes everything to the Chat and digests what it saw once things settle", async () => {
    const { connection, client } = fakeConnection();
    const pending: (() => void)[] = [];
    const watch = new ConversationWatch((run) => pending.push(run));
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    const seen: string[] = [];
    watch.tee(connection).connect(chatClient(seen));
    client().sessionUpdate({
      sessionId: "main",
      update: {
        sessionUpdate: "user_message_chunk",
        messageId: "u1",
        content: text("hello https://example.com"),
      },
    });
    client().sessionUpdate({
      sessionId: "main",
      update: { sessionUpdate: "user_message_chunk", messageId: "u1", content: text(" again") },
    });
    expect(seen).toEqual(["user_message_chunk", "user_message_chunk"]);
    expect(pending).toHaveLength(1);
    pending.shift()?.();
    expect(digests.at(-1)?.links).toEqual(["https://example.com"]);
    const answer = client().requestPermission({ sessionId: "main", title: "rm", options: [] });
    pending.shift()?.();
    expect(digests.at(-1)?.waiting).toBe("Permission for rm");
    await answer;
    pending.shift()?.();
    expect(digests.at(-1)?.waiting).toBeNull();
  });
  it("starts again from nothing for a new connection, and gives a late subscriber the last digest", () => {
    const first = fakeConnection();
    const watch = new ConversationWatch((run) => run());
    watch.tee(first.connection).connect(chatClient([]));
    first.client().sessionUpdate({
      sessionId: "main",
      update: { sessionUpdate: "user_message_chunk", messageId: "u1", content: text("old") },
    });
    const second = fakeConnection();
    watch.tee(second.connection).connect(chatClient([]));
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    expect(digests.at(-1)?.prompts).toEqual([]);
  });
});

describe("a watched conversation whose connection closed", () => {
  it("says nothing is working any more", () => {
    let client: ChatClient | undefined;
    const connection: ChatConnection = {
      sessionId: "main",
      prompt: async () => ({ stopReason: "end_turn", messageId: "m" }),
      cancel: async () => {},
      connect(given) {
        client = given;
        return () => {};
      },
    };
    const watch = new ConversationWatch((run) => run());
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    watch.tee(connection).connect({
      sessionUpdate: () => {},
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      createElicitation: async () => ({ action: "cancel" }),
    });
    client?.sessionUpdate({
      sessionId: "main",
      update: {
        sessionUpdate: "subagent_update",
        sessionId: "sub1",
        title: "Explore",
        state: { state: "running" },
      },
    });
    expect(digests.at(-1)?.subagents).toEqual([{ id: "sub1", title: "Explore", working: true }]);
    client?.closed?.("the host ended");
    expect(digests.at(-1)?.subagents).toEqual([{ id: "sub1", title: "Explore", working: false }]);
  });
});
