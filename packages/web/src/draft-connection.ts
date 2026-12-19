// What a new session's draft gives the Chat it is written in: no session yet,
// and a prompt that starts one.

import type { ChatConnection, ContentBlock } from "@adroit-app/chat-core";
import { SignInRequired } from "./sign-in.ts";

/** Why a start was refused: in words, or that it waits for a sign-in, as the agent says it. */
export type StartRefused = string | { signIn: string };

/**
 * A connection whose prompt starts the session with it; `start` says why when
 * it did not, and the prompt is refused with that. A start waiting for a
 * sign-in is answered through `auth`, and the prompt can then be sent again.
 */
export function draftConnection(
  start: (prompt: ContentBlock[]) => Promise<StartRefused | undefined>,
  auth?: ChatConnection["auth"],
): ChatConnection {
  // The Chat sends while a prompt is still being sent; only the first may start one.
  let starting = false;
  return {
    sessionId: "",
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
    connect: () => () => {},
  };
}
