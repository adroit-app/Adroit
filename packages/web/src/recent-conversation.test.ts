import type { ConversationReplay } from "@next-adroit/chat";
import { expect, it } from "vitest";
import { recentConversation } from "./conversation-cache.ts";

const replay = (texts: string[]): ConversationReplay => ({
  sessionId: "native",
  through: 999,
  stopped: false,
  updates: texts.map((text, at) => ({
    sessionId: "native",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: String(at),
      content: { type: "text", text },
    },
  })),
});
it("keeps recent readable history when a full conversation exceeds the byte limit", () => {
  const original = replay(Array.from({ length: 100 }, (_, at) => `${at}: ${"word ".repeat(10)}`));
  const recent = recentConversation(original, 2048, 8);
  expect(recent?.updates).toEqual(original.updates.slice(-8));
  expect(recent?.through).toBe(999);
  expect(new TextEncoder().encode(JSON.stringify(recent)).byteLength).toBeLessThanOrEqual(2048);
  expect(original.updates).toHaveLength(100);
});
it("skips one oversized update without losing the surrounding recent messages", () => {
  const original = replay(["Earlier", "huge".repeat(1000), "Latest"]);
  const recent = recentConversation(original, 600, 8);
  expect(recent?.updates).toEqual([original.updates[0], original.updates[2]]);
});
