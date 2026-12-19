import type { ContentBlock, SessionConfigOption } from "@adroit-app/chat-core";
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

  const model = (currentValue: string): SessionConfigOption => ({
    configId: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue,
    options: [
      { value: "large", name: "Large" },
      { value: "small", name: "Small" },
    ],
  });

  it("offers the agent's settings in the composer, whenever they are read", () => {
    const connection = draftConnection(async () => undefined);
    const controller = new ChatController(connection);
    expect(controller.state.configOptions).toEqual([]);
    connection.offer([model("large")]);
    expect(controller.state.configOptions).toEqual([model("large")]);
    // The Chat connects anew when it is moved in the page.
    controller.dispose();
    expect(new ChatController(connection).state.configOptions).toEqual([model("large")]);
  });

  it("holds what is picked until other settings are offered", async () => {
    const connection = draftConnection(async () => undefined);
    const controller = new ChatController(connection);
    connection.offer([model("large")]);
    controller.setConfigOption("model", "small");
    await expect.poll(() => controller.state.configOptions).toEqual([model("small")]);
    expect(connection.picked()).toEqual([{ configId: "model", type: "id", value: "small" }]);
    connection.offer([]);
    expect(controller.state.configOptions).toEqual([]);
    expect(connection.picked()).toEqual([]);
  });

  it("keeps what is picked when the same settings are read anew", async () => {
    const connection = draftConnection(async () => undefined);
    const controller = new ChatController(connection);
    connection.offer([model("large")]);
    await connection.setConfigOption?.("model", "small");
    expect(connection.refresh([model("large")])).toEqual([]);
    expect(connection.picked()).toEqual([{ configId: "model", type: "id", value: "small" }]);
    expect(connection.configOptions).toEqual([model("small")]);
    // The agent starts with the pick by itself now, so nothing is sent for it.
    expect(connection.refresh([model("small")])).toEqual([]);
    expect(connection.picked()).toEqual([]);
    expect(controller.state.configOptions).toEqual([model("small")]);
  });

  it("starts with a default picked by hand after the agent's default changed", async () => {
    const connection = draftConnection(async () => undefined);
    connection.offer([model("large")]);
    await connection.setConfigOption?.("model", "small");
    await connection.setConfigOption?.("model", "large");
    connection.refresh([model("small")]);
    expect(connection.picked()).toEqual([{ configId: "model", type: "id", value: "large" }]);
  });

  it("shows settings read anew as the agent gives them where nothing was picked", () => {
    const connection = draftConnection(async () => undefined);
    const controller = new ChatController(connection);
    connection.offer([model("large")]);
    expect(connection.refresh([model("small")])).toEqual([]);
    expect(controller.state.configOptions).toEqual([model("small")]);
    expect(connection.picked()).toEqual([]);
  });

  it("names a pick the settings read anew no longer offer", async () => {
    const connection = draftConnection(async () => undefined);
    connection.offer([model("large")]);
    await connection.setConfigOption?.("model", "small");
    const without = { ...model("large"), options: [{ value: "large", name: "Large" }] };
    expect(connection.refresh([without as SessionConfigOption])).toEqual(["Model"]);
    expect(connection.configOptions).toEqual([without]);
    expect(connection.picked()).toEqual([]);
  });

  it("refuses a change once the session is starting, which would not reach it", async () => {
    const connection = draftConnection(() => new Promise(() => {}));
    connection.offer([model("large")]);
    void connection.prompt({ prompt, idempotencyKey: "k" });
    await expect(connection.setConfigOption?.("model", "small")).rejects.toThrow("starting");
    expect(connection.picked()).toEqual([]);
  });
});
