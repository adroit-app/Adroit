import { type ChatState, initialState, type ToolEntry } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { ConversationWatch, conversationDigest, type Digest, type WatchedChat } from "./digest.ts";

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
  it("has no context while the agent leaves its use or its size unknown", () => {
    for (const context of [
      { used: null, size: 200_000, cost: null },
      { used: 50_000, size: null, cost: null },
    ])
      expect(conversationDigest(state({ context })).context).toBeNull();
  });
  it("leaves a prompt unfinished, not at work, once the session has ended", () => {
    const running = state({
      entries: [
        { kind: "user", id: "u1", content: [text("first")] },
        {
          kind: "turn",
          id: "t1",
          outcome: "running",
          stopReason: null,
          usage: null,
          error: null,
          thinkingTokens: null,
        },
      ],
    });
    expect(conversationDigest(running).prompts[0]?.outcome).toBe("running");
    expect(conversationDigest(running, 0, true).prompts[0]?.outcome).toBeNull();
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
    expect(waiting.waiting).toEqual({
      permission: true,
      about: "rm -rf build",
      entry: "ask1",
      at: null,
    });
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
    expect(digest.waiting?.about).toBe("first");
  });
  it("says what the agent is at by the last call under way, and nothing once closed", () => {
    const call = (id: string, status: ToolEntry["status"]): ToolEntry => ({
      kind: "tool",
      id,
      title: `call ${id}`,
      name: null,
      toolKind: "other",
      status,
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    });
    const at = state({
      entries: [call("a", "in_progress"), call("b", "pending"), call("c", "completed")],
    });
    expect(conversationDigest(at).doing).toBe("call b");
    expect(conversationDigest(at, 0, true).doing).toBeNull();
    expect(conversationDigest(state({ entries: [call("c", "completed")] })).doing).toBeNull();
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

describe("watching the conversation a Chat shows", () => {
  function fakeChat() {
    const listeners = new Set<() => void>();
    const events = new EventTarget();
    const ended = new AbortController();
    const chat = {
      controller: null as WatchedChat["controller"],
      addEventListener: (type: string, listener: () => void) =>
        events.addEventListener(type, listener),
    };
    return {
      chat,
      listening: () => listeners.size,
      connect(first: ChatState) {
        listeners.clear();
        let now = first;
        chat.controller = {
          get state() {
            return now;
          },
          closed: ended.signal,
          subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        };
        events.dispatchEvent(new Event("controller-change"));
        return (next: ChatState) => {
          now = next;
          for (const listener of listeners) listener();
        };
      },
      close: () => ended.abort(),
    };
  }
  const said = (id: string, words: string): ChatState["entries"] => [
    { kind: "user", id, content: [text(words)] },
  ];

  it("digests what the Chat holds once a burst of changes settles", () => {
    const { chat, connect } = fakeChat();
    const pending: (() => void)[] = [];
    const watch = new ConversationWatch((run) => pending.push(run));
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    watch.follow(chat);
    expect(pending).toHaveLength(0);
    const change = connect(state({}));
    change(state({ entries: said("u1", "hello") }));
    change(state({ entries: said("u1", "hello again") }));
    expect(pending).toHaveLength(1);
    pending.shift()?.();
    expect(digests).toHaveLength(1);
    expect(digests[0]?.prompts).toMatchObject([{ id: "u1", text: "hello again" }]);
  });

  it("goes on to the session the Chat is connected to next, and gives a late subscriber the last digest", () => {
    const { chat, connect } = fakeChat();
    const watch = new ConversationWatch((run) => run());
    watch.follow(chat);
    connect(state({ entries: said("u1", "old") }));
    connect(state({}));
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    expect(digests.map((one) => one.prompts)).toEqual([[]]);
  });

  it("says nothing is working any more once the connection closed", () => {
    const { chat, connect, close } = fakeChat();
    const watch = new ConversationWatch((run) => run());
    const digests: Digest[] = [];
    watch.subscribe((digest) => digests.push(digest));
    watch.follow(chat);
    connect(
      state({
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
      }),
    );
    expect(digests.at(-1)?.work[0]?.state).toBe("running");
    close();
    expect(digests.at(-1)?.work[0]?.state).toBe("ended");
  });
});
