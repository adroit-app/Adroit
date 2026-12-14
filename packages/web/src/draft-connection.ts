// What a new session's draft gives the Chat it is written in: no session yet,
// and a prompt that starts one.

import type { ChatConnection, ContentBlock } from "@adroit-app/chat-core";

/**
 * A connection whose prompt starts the session with it; `start` says why when
 * it did not, and the prompt is refused with that.
 */
export function draftConnection(
  start: (prompt: ContentBlock[]) => Promise<string | undefined>,
): ChatConnection {
  // The Chat sends while a prompt is still being sent; only the first may start one.
  let starting = false;
  return {
    sessionId: "",
    // Images are offered before the agent says whether it takes them: an
    // agent that does not refuses the first prompt once it has started.
    promptCapabilities: { image: true },
    async prompt({ prompt, idempotencyKey }) {
      if (starting) throw new Error("The session is already starting with the first prompt");
      starting = true;
      const refused = await start(prompt).catch((error: unknown) => String(error));
      if (refused !== undefined) {
        starting = false;
        throw new Error(refused);
      }
      // The session it started is shown in the draft's place, with its own messages.
      return { messageId: idempotencyKey };
    },
    async cancel() {},
    connect: () => () => {},
  };
}
