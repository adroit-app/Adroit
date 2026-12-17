import type { ChatClient, UpdateSessionNotification } from "@adroit-app/chat-core";
import { expect, it, vi } from "vitest";
import { replayConversation } from "./replay.ts";

it("replays a saved conversation as read-only updates without re-asking permission", async () => {
  const update: UpdateSessionNotification = {
    sessionId: "native",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: "saved",
      content: { type: "text", text: "Saved text" },
    },
  };
  const client = {
    sessionUpdate: vi.fn(),
    requestPermission: vi.fn(),
    createElicitation: vi.fn(),
    closed: vi.fn(),
  } as unknown as ChatClient;
  const connection = replayConversation({
    sessionId: "native",
    through: 4,
    stopped: false,
    updates: [update],
  });
  connection.connect(client);
  expect(client.sessionUpdate).toHaveBeenCalledWith(update);
  expect(client.requestPermission).not.toHaveBeenCalled();
  expect(client.createElicitation).not.toHaveBeenCalled();
  expect(client.closed).not.toHaveBeenCalled();
  await expect(connection.prompt({ prompt: [], idempotencyKey: "offline" })).rejects.toThrow(
    "read-only",
  );
  await connection.cancel();
});

it("finishes a saved stopped conversation after telling all of its updates", () => {
  const called: string[] = [];
  const client = {
    sessionUpdate: () => called.push("update"),
    closed: () => called.push("closed"),
  } as unknown as ChatClient;
  replayConversation({
    sessionId: "native",
    through: 2,
    stopped: true,
    updates: [
      {
        sessionId: "native",
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "saved",
          content: { type: "text", text: "Done" },
        },
      },
    ],
  }).connect(client);
  expect(called).toEqual(["update", "closed"]);
});
