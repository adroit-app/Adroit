// Signing in to an agent's account from a conversation: the Chat's sign-in
// card, answered with the sign-in the agent's profile has on its machine.

import type { ChatConnection } from "@adroit-app/chat-core";
import type { AskProfiles, MachineProfile } from "./profiles.ts";
import type { Terminal } from "./terminals.ts";

/** JSON-RPC's code for a request refused until the user signs in, as ACP gives it. */
const AUTH_REQUIRED = -32000;

/** A prompt refused until the user signs in, which the Chat answers with its sign-in card. */
export class SignInRequired extends Error {
  readonly code = AUTH_REQUIRED;
}

export interface SignIn {
  /** What a connection offers the Chat's card: one sign-in, in a terminal. */
  readonly auth: NonNullable<ChatConnection["auth"]>;
  /** Opens the sign-in's terminal, or shows the one still open. */
  open(): Promise<SigningIn>;
  /** Whether the machine says the account is signed in; false also when it cannot say. */
  signedIn(): Promise<boolean>;
  /** Calls `told` whenever the user may have signed in on the machine; returns a function that stops it. */
  onMaybeSignedIn(told: () => void): () => void;
}

/** A sign-in under way in its terminal. */
export interface SigningIn {
  /** Whether the machine can say how the account's sign-in stands. */
  readonly readable: boolean;
  /** Whether the account is signed in once the terminal is over, as `SignIn.signedIn` says it. */
  readonly signedIn: Promise<boolean>;
}

/**
 * Signing in to the account of the profile `agent` names when it is asked:
 * `shown` shows the terminal it runs in and settles once that is over, and
 * `failed` is given why none opened. `listeners` are those the caller tells when
 * the user may have signed in, from wherever they did. A
 * session that runs with `revision` of the profile is not signed in to with
 * another, which may name another account.
 */
export function profileSignIn(
  ask: AskProfiles,
  agent: () => string,
  shown: (terminal: Terminal) => Promise<void>,
  failed: (reason: unknown) => void,
  revision: () => string | undefined = () => undefined,
  listeners: Set<() => void> = new Set(),
): SignIn {
  const profile = async (named: string): Promise<MachineProfile> => {
    const reply = await ask({ op: "list" });
    if (reply.op === "refused") throw new Error(reply.reason);
    const found =
      reply.op === "listed" ? reply.catalog.profiles.find((one) => one.id === named) : undefined;
    if (!found) throw new Error(`The machine has no profile ${named} to sign in`);
    if ((revision() ?? found.revision) !== found.revision)
      throw new Error(
        `The profile ${named} changed since this session started; start a new session to use it`,
      );
    return found;
  };
  const status = async (named: string): Promise<unknown> => {
    const { id, revision } = await profile(named);
    const reply = await ask({ op: "status", profile: id, revision });
    // Refused for a kind whose sign-in cannot be read: only trying tells.
    return reply.op === "status" ? reply.status : "unknown";
  };
  const readStatus = (named: string) => status(named).catch(() => "unknown");
  const started = async (named: string): Promise<Terminal> => {
    const { id, revision } = await profile(named);
    const reply = await ask({ op: "login", profile: id, revision, cols: 80, rows: 24 });
    if (reply.op !== "login")
      throw new Error(
        reply.op === "refused" ? reply.reason : "The machine did not open a login terminal",
      );
    return reply.terminal;
  };
  interface Signing {
    terminal: Terminal;
    signedIn: Promise<boolean>;
  }
  const open = new Map<string, Promise<Signing>>();
  const followed = async (named: string, over: Promise<void>): Promise<boolean> => {
    await over;
    open.delete(named);
    return (await readStatus(named)) === "signedIn";
  };
  const begun = async (named: string): Promise<Signing> => {
    try {
      const terminal = await started(named);
      return { terminal, signedIn: followed(named, shown(terminal)) };
    } catch (reason) {
      open.delete(named);
      failed(reason);
      throw reason;
    }
  };
  return {
    auth: {
      methods: [{ id: "terminal", name: "Sign in", type: "terminal" }],
      async authenticate() {
        if ((await status(agent())) === "signedOut")
          throw new Error("The account is still signed out. Finish signing in in its terminal.");
      },
    },
    async open() {
      const named = agent();
      const under = open.get(named);
      const beginning = under ?? begun(named);
      open.set(named, beginning);
      const { terminal, signedIn } = await beginning;
      if (under) void shown(terminal);
      const readable = (await readStatus(named)) !== "unknown";
      return { readable, signedIn };
    },
    async signedIn() {
      const named = agent();
      return (await readStatus(named)) === "signedIn" && agent() === named;
    },
    onMaybeSignedIn(told) {
      listeners.add(told);
      return () => listeners.delete(told);
    },
  };
}
