import type { ContentBlock } from "@adroit-app/chat-core";
import { ChatController } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { draftConnection } from "./draft-connection.ts";

const prompt: ContentBlock[] = [
  { type: "text", text: "look at this" },
  { type: "image", data: "aGk=", mimeType: "image/png" },
];

describe("a draft's connection", () => {
  it("starts the session with the prompt sent, images and all", async () => {
    const started: ContentBlock[][] = [];
    const connection = draftConnection(async (sent) => {
      started.push(sent);
      return undefined;
    });
    await connection.prompt({ prompt, idempotencyKey: "k" });
    expect(started).toEqual([prompt]);
  });

  it("refuses the prompt with why the session did not start", async () => {
    const connection = draftConnection(async () => "Choose a project before creating a worktree");
    await expect(connection.prompt({ prompt, idempotencyKey: "k" })).rejects.toThrow(
      "Choose a project before creating a worktree",
    );
  });

  it("asks for a sign-in when the start waits for one, and sends the same prompt after it", async () => {
    const started: ContentBlock[][] = [];
    const connection = draftConnection(
      async (sent) => {
        started.push(sent);
        return started.length === 1 ? { signIn: "Claude Code is not signed in" } : undefined;
      },
      { methods: [{ id: "terminal", name: "Sign in", type: "terminal" }], async authenticate() {} },
    );
    const controller = new ChatController(connection);

    controller.send(prompt);
    await expect.poll(() => controller.state.signIn).not.toBeNull();
    expect(controller.auth?.methods).toHaveLength(1);

    await controller.signIn("terminal");
    expect(controller.state.signIn).toBeNull();
    controller.retrySignedOut();
    await expect.poll(() => started).toEqual([prompt, prompt]);
  });

  it("starts one session however many prompts are sent while it starts", async () => {
    let starts = 0;
    let finish: (refused: string | undefined) => void = () => {};
    const connection = draftConnection(() => {
      starts += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const first = connection.prompt({ prompt, idempotencyKey: "k1" });
    const second = connection.prompt({ prompt, idempotencyKey: "k2" });
    await expect(second).rejects.toThrow("already");
    finish(undefined);
    await first;
    await expect(connection.prompt({ prompt, idempotencyKey: "k3" })).rejects.toThrow("already");
    expect(starts).toBe(1);
  });

  it("starts again once a start was refused", async () => {
    let starts = 0;
    const connection = draftConnection(async () => {
      starts += 1;
      return starts === 1 ? "No such folder" : undefined;
    });
    await expect(connection.prompt({ prompt, idempotencyKey: "k1" })).rejects.toThrow();
    await connection.prompt({ prompt, idempotencyKey: "k1" });
    expect(starts).toBe(2);
  });

  it("takes images, since the agent is not asked before it starts", () => {
    expect(draftConnection(async () => undefined).promptCapabilities?.image).toBe(true);
  });
});
