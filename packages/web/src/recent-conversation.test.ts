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
it("ends the saved part at an update too large to keep, so none is missing from it", () => {
  const original = replay(["Earlier", "huge".repeat(1000), "Latest"]);
  const recent = recentConversation(original, 600, 8);
  expect(recent?.updates).toEqual([original.updates[2]]);
});
it("saves nothing when the latest update alone is too large to keep", () => {
  const original = replay(["Earlier", "huge".repeat(1000)]);
  expect(recentConversation(original, 600, 8)).toBeUndefined();
});
it("keeps where each kept update lies in the log", () => {
  const original = { ...replay(["a", "huge".repeat(1000), "b", "c"]), seqs: [3, 5, 8, 9] };
  const recent = recentConversation(original, 600, 8);
  expect(recent?.seqs).toEqual([8, 9]);
});
it("refuses a copy whose places do not match its updates", () => {
  expect(recentConversation({ ...replay(["a", "b"]), seqs: [1] }, 600, 8)).toBeUndefined();
});
