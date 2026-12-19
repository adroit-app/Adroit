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
  /** Opens the sign-in's terminal; nothing is left for the user to run by hand. */
  open(): Promise<null>;
  /** Whether the machine says the account is signed in; false also when it cannot say. */
  signedIn(): Promise<boolean>;
}

/**
 * Signing in to the account of the profile `agent` names when it is asked:
 * `shown` is given the terminal it runs in, and `failed` why none opened. A
 * session that runs with `revision` of the profile is not signed in to with
 * another, which may name another account.
 */
export function profileSignIn(
  ask: AskProfiles,
  agent: () => string,
  shown: (terminal: Terminal) => void,
  failed: (reason: unknown) => void,
  revision: () => string | undefined = () => undefined,
): SignIn {
  const profile = async (): Promise<MachineProfile> => {
    const reply = await ask({ op: "list" });
    if (reply.op === "refused") throw new Error(reply.reason);
    const found =
      reply.op === "listed" ? reply.catalog.profiles.find((one) => one.id === agent()) : undefined;
    if (!found) throw new Error(`The machine has no profile ${agent()} to sign in`);
    if ((revision() ?? found.revision) !== found.revision)
      throw new Error(
        `The profile ${agent()} changed since this session started; start a new session to use it`,
      );
    return found;
  };
  const status = async (): Promise<unknown> => {
    const { id, revision } = await profile();
    const reply = await ask({ op: "status", profile: id, revision });
    // Refused for a kind whose sign-in cannot be read: only trying tells.
    return reply.op === "status" ? reply.status : "unknown";
  };
  return {
    auth: {
      methods: [{ id: "terminal", name: "Sign in", type: "terminal" }],
      async authenticate() {
        if ((await status()) === "signedOut")
          throw new Error("The account is still signed out. Finish signing in in its terminal.");
      },
    },
    async open() {
      try {
        const { id, revision } = await profile();
        const reply = await ask({ op: "login", profile: id, revision, cols: 80, rows: 24 });
        if (reply.op !== "login")
          throw new Error(
            reply.op === "refused" ? reply.reason : "The machine did not open a login terminal",
          );
        shown(reply.terminal);
        return null;
      } catch (reason) {
        failed(reason);
        throw reason;
      }
    },
    signedIn: async () => (await status().catch(() => "unknown")) === "signedIn",
  };
}
