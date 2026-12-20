import { type ChatClient, type ChatConnection, ChatController } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { answerSignIn, type SignInChat } from "./sign-in-card.ts";

type Update = Parameters<ChatClient["sessionUpdate"]>[0]["update"];

const running: Update = { sessionUpdate: "state_update", state: "running" };
const signedOut: Update = {
  sessionUpdate: "state_update",
  state: "idle",
  stopReason: "error",
  error: { code: -32000, message: "Authentication required" },
};

/** A Chat showing a session of which `tell` tells, and whose account is as `account` says. */
function shown() {
  let client: ChatClient | undefined;
  const connection: ChatConnection = {
    sessionId: "s",
    async prompt({ idempotencyKey }) {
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
  };
  const account = { signedIn: false };
  const listeners = new Set<() => void>();
  const terminals: { over(): void }[] = [];
  const card = answerSignIn(chat, {
    auth: { methods: [], authenticate: async () => {} },
    async open() {
      const over = new Promise<void>((resolve) => terminals.push({ over: resolve }));
      return { signedIn: over.then(() => account.signedIn) };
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
  it("asks to continue while its terminal is still open", async () => {
    const { controller, tell, press } = shown();
    tell(running, signedOut);
    expect(await press()).toBeNull();
    expect(controller.state.signIn).not.toBeNull();
  });

  it("goes by itself once its terminal ends with the account signed in", async () => {
    const { controller, tell, press, account, listeners, terminals } = shown();
    tell(running, signedOut);
    await press();
    expect(controller.state.signIn).not.toBeNull();
    account.signedIn = true;
    terminals[0]?.over();
    for (const told of listeners) told();
    await settle();
    expect(controller.state.signIn).toBeNull();
  });

  it("stays when its terminal ends with the account still signed out", async () => {
    const { controller, tell, press, listeners, terminals } = shown();
    tell(running, signedOut);
    await press();
    terminals[0]?.over();
    for (const told of listeners) told();
    await settle();
    expect(controller.state.signIn).not.toBeNull();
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
