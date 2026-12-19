// What a new session's draft gives the Chat it is written in: no session yet,
// the settings one would start with, and a prompt that starts it.

import type {
  ChatClient,
  ChatConnection,
  ContentBlock,
  SessionConfigOption,
} from "@adroit-app/chat-core";
import { startupValues, withStartupValue } from "@next-adroit/chat";
import { SignInRequired } from "./sign-in.ts";

/** Why a start was refused: in words, or that it waits for a sign-in, as the agent says it. */
export type StartRefused = string | { signIn: string };

export interface DraftConnection extends ChatConnection {
  /** Offers the settings the agent would start with, in place of those offered and picked before. */
  offer(options: SessionConfigOption[]): void;
  /** The settings picked away from those offered, as ACP values to start the session with. */
  picked(): unknown[];
}

/**
 * A connection whose prompt starts the session with it; `start` says why when
 * it did not, and the prompt is refused with that. A start waiting for a
 * sign-in is answered through `auth`, and the prompt can then be sent again.
 */
export function draftConnection(
  start: (prompt: ContentBlock[]) => Promise<StartRefused | undefined>,
  auth?: ChatConnection["auth"],
): DraftConnection {
  // The Chat sends while a prompt is still being sent; only the first may start one.
  let starting = false;
  let offered: SessionConfigOption[] = [];
  let options: SessionConfigOption[] = [];
  let client: ChatClient | undefined;
  return {
    sessionId: "",
    get configOptions() {
      return options;
    },
    offer(next) {
      offered = next;
      options = next;
      client?.sessionUpdate({
        sessionId: "",
        update: { sessionUpdate: "config_option_update", configOptions: next },
      });
    },
    picked: () => startupValues(offered, options),
    async setConfigOption(configId, value) {
      if (starting) throw new Error("The session is already starting");
      options = withStartupValue(options, configId, value);
      return options;
    },
    ...(auth ? { auth } : {}),
    // Images are offered before the agent says whether it takes them: an
    // agent that does not refuses the first prompt once it has started.
    promptCapabilities: { image: true },
    async prompt({ prompt, idempotencyKey }) {
      if (starting) throw new Error("The session is already starting with the first prompt");
      starting = true;
      const refused = await start(prompt).catch((error: unknown) => String(error));
      if (refused !== undefined) {
        starting = false;
        if (typeof refused === "string") throw new Error(refused);
        throw new SignInRequired(refused.signIn);
      }
      // The session it started is shown in the draft's place, with its own messages.
      return { messageId: idempotencyKey };
    },
    async cancel() {},
    connect(to) {
      client = to;
      return () => {
        if (client === to) client = undefined;
      };
    },
  };
}
