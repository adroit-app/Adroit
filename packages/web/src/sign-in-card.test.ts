import {
  type ChatClient,
  type ChatConnection,
  ChatController,
  type ContentBlock,
} from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { SignInRequired } from "./sign-in.ts";
import { answerSignIn, type SignInChat } from "./sign-in-card.ts";

const text = (said: string): ContentBlock[] => [{ type: "text", text: said }];

type Update = Parameters<ChatClient["sessionUpdate"]>[0]["update"];

const running: Update = { sessionUpdate: "state_update", state: "running" };
const ended: Update = { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" };
const signedOut: Update = {
  sessionUpdate: "state_update",
  state: "idle",
  stopReason: "error",
  error: { code: -32000, message: "Authentication required" },
};
const says = (messageId: string): Update => ({
  sessionUpdate: "agent_message_chunk",
  messageId,
  content: { type: "text", text: "Working" },
});

/** A Chat showing a session of which `tell` tells, and whose account is as `account` says. */
function shown(refuses = false) {
  let client: ChatClient | undefined;
  const connection: ChatConnection = {
    sessionId: "s",
    async prompt({ idempotencyKey }) {
      if (refuses) throw new SignInRequired("signed out");
      return { messageId: idempotencyKey };
    },
    async cancel() {},
    connect(to) {
      client = to;
      return () => {};
    },
  };
  const controller = new ChatController(connection);
  const chat: SignInChat = {
    controller,
    terminalSignIn: null,
    addEventListener() {},
  };
  const account = { signedIn: false, readable: true };
  const listeners = new Set<() => void>();
  const terminals: { over(): void }[] = [];
  const card = answerSignIn(chat, {
    auth: { methods: [], authenticate: async () => {} },
    async open() {
      const over = new Promise<void>((resolve) => terminals.push({ over: resolve }));
      return {
        readable: account.readable,
        signedIn: over.then(() => account.signedIn),
      };
    },
    signedIn: async () => account.signedIn,
    onMaybeSignedIn(told) {
      listeners.add(told);
      return () => listeners.delete(told);
    },
  });
  const tell = (...updates: Update[]) => {
    for (const update of updates) client?.sessionUpdate({ sessionId: "s", update });
  };
  const press = () => chat.terminalSignIn?.({ id: "terminal", name: "Sign in" });
  return { controller, card, tell, press, account, listeners, terminals };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the Chat's sign-in card", () => {
  it("stays while the agent does nothing more, or only begins to", () => {
    const { controller, tell } = shown();
    tell(running, says("m1"), signedOut);
    expect(controller.state.signIn).not.toBeNull();
    tell(running);
    expect(controller.state.signIn).not.toBeNull();
    tell(signedOut);
    expect(controller.state.signIn).not.toBeNull();
  });

  it("goes once the agent works again, offering no prompt it already has", () => {
    const { controller, tell } = shown();
    tell(running, signedOut, running, says("m1"));
    expect(controller.state.signIn).toBeNull();
    expect(controller.state.retry).toBeNull();
  });

  it("asks again when a later turn fails for want of a sign-in", () => {
    const { controller, tell } = shown();
    tell(running, signedOut, running, says("m1"), ended, running, signedOut);
    expect(controller.state.signIn).not.toBeNull();
  });

  it("is not asked again by the same failure told again", () => {
    const { controller, tell } = shown();
    tell(running, signedOut);
    controller.signedIn();
    tell({ ...signedOut, background: [] });
    expect(controller.state.signIn).toBeNull();
  });

  it("keeps offering the prompt to send again when its failure is told again", async () => {
    const { controller, tell } = shown();
    controller.send(text("Fix it"));
    await settle();
    tell(running, signedOut);
    controller.signedIn();
    expect(controller.state.retry).not.toBeNull();
    tell(signedOut);
    expect(controller.state.signIn).toBeNull();
    expect(controller.state.retry?.prompt).toEqual(text("Fix it"));
  });

  it("stays for a prompt refused after work that went well", async () => {
    const { controller, tell } = shown(true);
    tell(running, signedOut, running, says("m1"), ended);
    controller.send(text("Go on"));
    await settle();
    expect(controller.state.signIn?.retry?.prompt).toEqual(text("Go on"));
  });

  it("goes by itself once its terminal ends with the account signed in", async () => {
    const { controller, tell, press, account, listeners, terminals } = shown();
    tell(running, signedOut);
    let continues = false;
    void press()?.then(() => {
      continues = true;
    });
    await settle();
    expect(controller.state.signIn).not.toBeNull();
    account.signedIn = true;
    terminals[0]?.over();
    for (const told of listeners) told();
    await settle();
    expect(controller.state.signIn).toBeNull();
    // Settling would have the Chat ask for Continue the next time it needs a sign-in.
    expect(continues).toBe(false);
  });

  it("stays when its terminal ends with the account still signed out", async () => {
    const { controller, tell, press, listeners, terminals } = shown();
    tell(running, signedOut);
    void press();
    await settle();
    terminals[0]?.over();
    for (const told of listeners) told();
    await settle();
    expect(controller.state.signIn).not.toBeNull();
  });

  it("asks to continue for an account whose sign-in cannot be read", async () => {
    const { tell, press, account } = shown();
    account.readable = false;
    tell(running, signedOut);
    expect(await press()).toBeNull();
  });

  it("goes when the account was signed in to from elsewhere, until it is closed", async () => {
    const { controller, card, tell, account, listeners } = shown();
    tell(running, signedOut);
    account.signedIn = true;
    for (const told of listeners) told();
    await settle();
    expect(controller.state.signIn).toBeNull();
    card.close();
    expect(listeners.size).toBe(0);
  });

  it("stays when a new failure came while the account was asked about", async () => {
    const { controller, card, tell, account } = shown();
    tell(running, signedOut);
    account.signedIn = true;
    const checked = card.check();
    tell(running, signedOut);
    await checked;
    expect(controller.state.signIn).not.toBeNull();
  });
});
