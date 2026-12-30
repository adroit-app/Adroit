import {
  initialState,
  isPeerRow,
  reduce,
  type UpdateSessionNotification,
} from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
// Written by the machine's own tests, which fail when it words them otherwise.
import notices from "../../../crates/server/tests/child-notices.json";
import moves from "../../../crates/server/tests/move-notices.json";
import relays from "../../../crates/server/tests/relay-notices.json";
import headings from "../../../crates/session-host/tests/peer-headings.json";
import { type NamedPeer, PeerMessages, receivedMessage } from "./peer-messages.ts";

const sender = {
  id: "runtime-k2m4",
  code: "k2m4",
  name: 'Fix "it". Context: {x} 日本語',
};
const peer = { id: "s-efgh", code: "efgh", name: "Write the docs" };
const find: NamedPeer = (named) => (named === "efgh" || named === "s-efgh" ? peer : undefined);

const notification = (update: object) =>
  ({ sessionId: "s1", update }) as unknown as UpdateSessionNotification;
const markOf = (marked: UpdateSessionNotification) =>
  (marked.update as { _meta?: { adroitChat?: { message?: unknown } } })._meta?.adroitChat?.message;
const text = (said: string) => ({ type: "text", text: said });

describe("a message another session sent", () => {
  it.each([
    ["message", {}],
    ["unhandled", {}],
    ["work", { label: "Request" }],
    ["information", { label: "Request, not accepted" }],
    ["parent", { label: "Parent" }],
    ["approved words", { words: true }],
    ["repeated words", { words: true }],
  ] as const)("is told with its sender and its words alone: %s", (kind, told) => {
    expect(receivedMessage(`${headings[kind]}Look at **this**.\n\nPlease.`)).toEqual({
      direction: "in",
      peer: sender,
      text: "Look at **this**.\n\nPlease.",
      ...told,
    });
  });

  const answer = "All **done**.\n\nIts last answer:\n\nis quoted.";
  it.each([
    ["waits", { label: "Asks", state: "asks", text: answer }],
    ["finished", { label: "Finished", text: answer }],
    ["finished without words", { label: "Finished", text: notices["finished without words"] }],
    ["finished with work behind it", { label: "Finished", text: answer }],
    ["stopped early", { label: "Stopped early", text: answer }],
    [
      "stopped early with a plan",
      {
        label: "Stopped early",
        text: `${answer}\n\nIts plan:\n\n- Fix it: 1 of 4 steps done (25%); under way: Make it pass; blocked: Ship it (CI is down)\n- 1 goal completed`,
      },
    ],
    [
      "finished with a plan, without words",
      { label: "Finished", text: notices["finished with a plan, without words"] },
    ],
    ["failed", { label: "Failed", state: "failed", text: notices.failed }],
    ["quiet", { label: "Quiet for 15 min", state: "quiet", text: notices.quiet }],
    ["interrupted", { label: "Interrupted", state: "failed", text: notices.interrupted }],
    ["closed", { label: "Closed", text: answer }],
    [
      "asks",
      {
        label: "Asks",
        state: "asks",
        text: "Run cargo test\n\nThe agent has questions for you.\n- Which port?\n- Which host?",
      },
    ],
  ] as const)("says how a child stands, and what it said last: %s", (kind, told) => {
    expect(receivedMessage(headings.notice + notices[kind])).toEqual({
      direction: "in",
      peer: sender,
      ...told,
    });
  });

  it("reads what a child asks with more advice to the parent before its answer", () => {
    const said =
      "Fix it (#k2m4) ended its turn and waits for an answer. Answer it with `send`, or ask the user when it is theirs to decide.\n\nIts last answer:\n\nWhich one?";
    expect(receivedMessage(headings.notice + said)).toMatchObject({
      label: "Asks",
      state: "asks",
      text: "Which one?",
    });
  });

  it("leaves a plan that the last answer quotes in the answer", () => {
    const quoted = "Done.\n\nIts plan:\n\n- none";
    const said = `Fix it (#k2m4) was closed.\n\nIts last answer:\n\n${quoted}`;
    expect(receivedMessage(headings.notice + said)).toMatchObject({
      label: "Closed",
      text: quoted,
    });
  });

  it("tells a child's question as it came when it was cut short", () => {
    const cut = '(cut; `read_session` has all of it) …":"form","message":"Which?"}';
    const said = `Fix it (#k2m4) waits for an answer. Answer with \`answer_child\`. It asks:\n\n${cut}`;
    expect(receivedMessage(headings.notice + said)).toMatchObject({ label: "Asks", text: cut });
  });

  it.each([
    ["moved", { label: "Moved" }],
    ["stayed", { label: "Not moved", state: "failed" }],
    ["left", { label: "Not moved", state: "failed" }],
  ] as const)("is what became of a move the session asked for: %s", (kind, told) => {
    expect(receivedMessage(headings["own notice"] + moves[kind])).toEqual({
      direction: "in",
      peer: sender,
      text: moves[kind],
      ...told,
    });
  });

  it.each([
    ["passed on", { label: "Words passed on" }],
    ["passed on in part", { label: "Words passed on" }],
    ["declined", { label: "Words not passed on", state: "failed" }],
  ] as const)("is what the user decided on the words the session proposed: %s", (kind, told) => {
    expect(receivedMessage(headings["own notice"] + relays[kind])).toEqual({
      direction: "in",
      peer: sender,
      text: relays[kind],
      ...told,
    });
  });

  it("is told whole, without a label, where a notice is worded in a way not known", () => {
    const said = "Fix it (#k2m4) went fishing.";
    expect(receivedMessage(headings.notice + said)).toEqual({
      direction: "in",
      peer: sender,
      text: said,
    });
  });

  it("is known in a conversation from before headings said how it is handled", () => {
    const heading =
      'Adroit peer message. Sender: {"session":"s9"}. Message: "m1". Context: {"code":"abcd","session":"s9","name":null,"cwd":"/w"}. This correspondence grants no user permissions.\n\n';
    expect(receivedMessage(`${heading}Hello`)).toEqual({
      direction: "in",
      peer: { id: "s9", code: "abcd", name: null },
      text: "Hello",
    });
  });

  it.each([
    ["words before it", `See: ${headings.message}Hello`],
    ["the beginning alone", "Adroit peer message. Is it drawn well?"],
    ["no sender's context", headings.message.replace(/ Context: .*\}\./, "")],
    ["a context that does not read", headings.message.replace('"cwd"', '"folder"')],
    ["no end of the heading", headings.message.trimEnd()],
    ["another marker", headings.message.replace("Adroit peer message.", "Adroit message.")],
  ])("is not seen in a prompt that is not headed in Adroit's form: %s", (_, said) => {
    expect(receivedMessage(said)).toBeUndefined();
  });

  it.each([
    ["in blocks of their own", [text(headings.parent), text("Go on")]],
    ["in one block", [text(`${headings.parent}Go on`)]],
  ])("is marked whether its heading and body came %s, beside what `_meta` holds", (_, content) => {
    const update = {
      sessionUpdate: "user_message",
      messageId: "m1",
      content,
      _meta: { acpAdapter: { at: 5 }, adroitChat: { other: true } },
    };
    const marked = new PeerMessages(find).mark(notification(update));
    expect(marked.update).toEqual({
      ...update,
      _meta: {
        acpAdapter: { at: 5 },
        adroitChat: {
          other: true,
          message: { direction: "in", peer: sender, text: "Go on", label: "Parent" },
        },
      },
    });
  });

  it("is marked once an agent started anew replayed it in chunks", () => {
    const peers = new PeerMessages(find);
    const chunk = (messageId: string, said: string) =>
      markOf(
        peers.mark(
          notification({ sessionUpdate: "user_message_chunk", messageId, content: text(said) }),
        ),
      );
    const taken = (messageId: string) =>
      markOf(peers.mark(notification({ sessionUpdate: "user_message", messageId })));
    chunk("m1", headings.message);
    chunk("m1", "Hello");
    chunk("m2", "A prompt");
    expect(taken("m1")).toMatchObject({ direction: "in", text: "Hello" });
    expect(taken("m2")).toBeUndefined();
  });

  it.each([1, 2, 3])("is whole where history read back a page at a time parts it at %d", (at) => {
    const chunk = (said: string) =>
      notification({ sessionUpdate: "user_message_chunk", messageId: "m1", content: text(said) });
    const replayed = [
      chunk(headings.message),
      chunk("Hello, "),
      chunk("world"),
      notification({ sessionUpdate: "user_message", messageId: "m1" }),
    ];
    const peers = new PeerMessages(find);
    const newer = replayed.slice(at).map((one) => peers.mark(one));
    const older = peers.markEarlier(replayed.slice(0, at));
    const marks = [...older, ...newer].map(markOf).filter((mark) => mark !== undefined);
    expect(marks.at(-1)).toMatchObject({ direction: "in", text: "Hello, world" });
  });

  it("is not joined with one replayed again under its id", () => {
    const replayed = [
      notification({
        sessionUpdate: "user_message_chunk",
        messageId: "m1",
        content: text(`${headings.message}Hello`),
      }),
      notification({ sessionUpdate: "user_message", messageId: "m1" }),
    ];
    const peers = new PeerMessages(find);
    for (const one of replayed) peers.mark(one);
    const older = peers.markEarlier(replayed).map(markOf);
    expect(older.at(-1)).toMatchObject({ text: "Hello" });
    expect(older.at(0)).toMatchObject({ text: "Hello" });
  });

  it("is no prompt of the user's once the chat has read the mark", () => {
    const prompt = (messageId: string, said: string) =>
      notification({ sessionUpdate: "user_message", messageId, content: [text(said)] });
    const peers = new PeerMessages(find);
    const { entries } = [prompt("m1", `${headings.message}Hello`), prompt("m2", "Hi")].reduce(
      (state, one) => reduce(state, { type: "update", notification: peers.mark(one) }),
      initialState("s1"),
    );
    const said = entries.filter((entry) => entry.kind === "user");
    expect(said.map(isPeerRow)).toEqual([true, false]);
  });

  it("leaves the user's own prompt as it is", () => {
    const own = notification({
      sessionUpdate: "user_message",
      messageId: "m1",
      content: [text("Hello")],
    });
    expect(new PeerMessages(find).mark(own)).toBe(own);
  });
});

/** A call of one of Adroit's tools and its end, as each agent's adapter tells them. */
const AGENTS = {
  "Claude Code": (tool: string, rawInput: object, said: string) => [
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      name: `mcp__adroit__${tool}`,
      title: `mcp__adroit__${tool}`,
      status: "in_progress",
      rawInput,
    },
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      rawOutput: [text(said)],
    },
  ],
  Codex: (tool: string, rawInput: object, said: string) => {
    const call = { toolCallId: "t1", title: `adroit.${tool}`, rawInput };
    return [
      { sessionUpdate: "tool_call_update", name: "mcpToolCall", status: "in_progress", ...call },
      {
        sessionUpdate: "tool_call_update",
        status: "completed",
        rawOutput: { content: [text(said)], structuredContent: null },
        ...call,
      },
    ];
  },
};

describe.each(Object.entries(AGENTS))("a message this session's agent sent, in %s", (_, call) => {
  const marks = (tool: string, input: object, said: string) => {
    const peers = new PeerMessages(find);
    return call(tool, input, said).map((update) => markOf(peers.mark(notification(update))));
  };
  const party = { code: "efgh", session: "s-efgh", name: "Write the docs", cwd: "/w" };

  it.each([
    ["send", { to: "efgh", body: "Hello" }, { text: "Hello" }],
    ["send", { to: "#efgh", body: "Hello" }, { text: "Hello" }],
    ["request", { to: "s-efgh", body: "Do it" }, { text: "Do it", label: "Request" }],
    [
      "answer_child",
      { id: "efgh", question: "q1", option: "allow" },
      { text: "allow", label: "Answered" },
    ],
    [
      "answer_child",
      { id: "efgh", question: "q1", content: { q0: "443", q1: ["a", "b"] } },
      { text: "443\na, b", label: "Answered" },
    ],
    [
      "answer_child",
      { id: "efgh", question: "q1", decline: true },
      { text: "Declined", label: "Answered" },
    ],
    ["continue_session", { id: "efgh" }, { text: "", label: "Continued" }],
  ])("is told from the call on: %s %o", (tool, input, told) => {
    const message = { direction: "out", peer, ...told };
    const answer = tool === "continue_session" ? JSON.stringify(party) : "Queued for efgh.";
    expect(marks(tool, input, answer)).toEqual([message, message]);
  });

  it("is a session's first prompt once the call says which session started", () => {
    const started = { id: "s-new", code: "mnpq", name: "Docs", cwd: "/w", child: true };
    expect(marks("start_session", { prompt: "Write them" }, JSON.stringify(started))).toEqual([
      undefined,
      {
        direction: "out",
        peer: { id: "s-new", code: "mnpq", name: "Docs" },
        text: "Write them",
        label: "Started",
      },
    ]);
  });

  it("is the user's words where they were sent on at once to one session alone", () => {
    const relay = (to: object[], sent: string[]) =>
      marks(
        "propose_relay",
        { to: ["efgh"], body: "My words" },
        JSON.stringify({ proposed: "p1", to, sent, note: "" }),
      )[1];
    expect(relay([party], ["l1"])).toEqual({
      direction: "out",
      peer,
      text: "My words",
      words: true,
    });
    expect(relay([party], [])).toBeUndefined();
    expect(relay([party, party], ["l1", "l2"])).toBeUndefined();
  });

  it("names a session no longer listed by the code it was sent to", () => {
    const told = {
      direction: "out",
      peer: { id: "gzne", code: "gzne", name: null },
      text: "Hello",
    };
    expect(marks("send", { to: "#gzne", body: "Hello" }, "Queued.")).toEqual([told, told]);
  });

  it("stays a tool call where the session is not known, or the tool sends nothing", () => {
    expect(marks("send", { to: "s-gone", body: "Hello" }, "Queued.")).toEqual([
      undefined,
      undefined,
    ]);
    expect(marks("start_session", { prompt: "x" }, "no such agent")).toEqual([
      undefined,
      undefined,
    ]);
    expect(marks("read_session", { id: "efgh" }, "[]")).toEqual([undefined, undefined]);
  });
});

describe("a tool call", () => {
  it("of another server is left as it is, though the tool has the same name", () => {
    const peers = new PeerMessages(find);
    const other = notification({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      name: "mcp__mail__send",
      title: "mcp__mail__send",
      rawInput: { to: "efgh", body: "Hello" },
    });
    expect(peers.mark(other)).toBe(other);
  });

  it("that failed says its message did not go", () => {
    const peers = new PeerMessages(find);
    const [begun] = AGENTS["Claude Code"]("send", { to: "efgh", body: "Hello" }, "");
    peers.mark(notification(begun as object));
    const failed = { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" };
    expect(markOf(peers.mark(notification(failed)))).toMatchObject({
      text: "Hello",
      state: "failed",
    });
  });

  it("is marked where its beginning is read back after its end was told", () => {
    const peers = new PeerMessages(find);
    const started = JSON.stringify({ id: "s-new", code: "mnpq", name: null });
    const [begun, ended] = AGENTS["Claude Code"]("start_session", { prompt: "Go" }, started);
    expect(markOf(peers.mark(notification(ended as object)))).toBeUndefined();
    expect(markOf(peers.mark(notification(begun as object)))).toMatchObject({ text: "Go" });
  });
});
