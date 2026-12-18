import type { ChatConnection, UpdateSessionNotification } from "@adroit-app/chat-core";

/** A received conversation, not its requests or any authority to answer them. */
export interface ConversationReplay {
  sessionId: string;
  through: number;
  stopped: boolean;
  updates: readonly UpdateSessionNotification[];
  /** Where each of `updates` lies in the session's log, so what is older can be asked for. */
  seqs?: readonly number[];
}

export function replayConversation(replay: ConversationReplay): ChatConnection {
  return {
    sessionId: replay.sessionId,
    promptCapabilities: { image: false },
    async prompt() {
      throw new Error("the saved conversation is read-only until it reconnects");
    },
    async cancel() {},
    connect(client) {
      for (const update of replay.updates) client.sessionUpdate(update);
      if (replay.stopped) client.closed?.(null);
      return () => {};
    },
  };
}
