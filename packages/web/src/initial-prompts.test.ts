import type { ContentBlock } from "@adroit-app/chat-core";
import { expect, it } from "vitest";
import { InitialPrompts, joinFirst } from "./initial-prompts.ts";

const hello: ContentBlock[] = [{ type: "text", text: "hello" }];
const taken = { messageId: "u1" };

it("delivers the first prompt once readiness arrives without opening a view", async () => {
  const queue = new InitialPrompts(() => "key");
  const sent: unknown[] = [];
  let finish = () => {};
  const send = async (...args: unknown[]) => {
    sent.push(args);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return taken;
  };
  queue.add("s1", hello);
  await queue.flush([], send);
  expect(sent).toEqual([]);
  const first = queue.flush(["s1"], send);
  await queue.flush(["s1"], send);
  expect(sent).toEqual([["s1", hello, "key"]]);
  finish();
  await first;
  await queue.flush(["s1"], send);
  expect(sent).toHaveLength(1);
});

it("delivers the images the first prompt carries with its text", async () => {
  const queue = new InitialPrompts(() => "key");
  const prompt: ContentBlock[] = [
    { type: "text", text: "what is this" },
    { type: "image", data: "aGk=", mimeType: "image/png" },
  ];
  const sent: unknown[] = [];
  queue.add("s1", prompt);
  await queue.flush(["s1"], async (...args) => {
    sent.push(args);
    return taken;
  });
  expect(sent).toEqual([["s1", prompt, "key"]]);
});

it("keeps nothing for a session started with no prompt", async () => {
  const queue = new InitialPrompts(() => "key");
  const sent: unknown[] = [];
  queue.add("s1", []);
  await queue.flush(["s1"], async (...args) => {
    sent.push(args);
    return taken;
  });
  expect(sent).toEqual([]);
});

it("keeps the same delivery key after a failure and reports the error", async () => {
  const queue = new InitialPrompts(() => "stable-key");
  const sent: unknown[] = [];
  const errors: unknown[] = [];
  queue.add("s1", hello);
  await queue.flush(
    ["s1"],
    async () => {
      throw new Error("lost");
    },
    (error) => errors.push(error),
  );
  await queue.flush(["s1"], async (...args) => {
    sent.push(args);
    return taken;
  });
  expect(errors).toHaveLength(1);
  expect(sent).toEqual([["s1", hello, "stable-key"]]);
});

it("tells the conversation showing it once the agent took the prompt in", async () => {
  const queue = new InitialPrompts(() => "key");
  queue.add("s1", hello);
  const shown = queue.show("s1");
  expect(shown?.prompt).toBe(hello);
  await queue.flush(["s1"], async () => taken);
  expect(await shown?.answer).toBe(taken);
  expect(queue.prompt("s1")).toBeUndefined();
  expect(queue.show("s1")).toBeUndefined();
});

it("leaves a refused prompt to the conversation showing it", async () => {
  const queue = new InitialPrompts(() => "key");
  const refusal = { code: -32000, message: "sign in first" };
  const errors: unknown[] = [];
  let sends = 0;
  const send = async () => {
    sends += 1;
    throw refusal;
  };
  queue.add("s1", hello);
  const shown = queue.show("s1");
  await queue.flush(["s1"], send, (error) => errors.push(error));
  await expect(shown?.answer).rejects.toBe(refusal);
  await queue.flush(["s1"], send, (error) => errors.push(error));
  expect(sends).toBe(1);
  expect(errors).toEqual([]);
  expect(queue.prompt("s1")).toBeUndefined();
  shown?.release();
  const again = queue.show("s1");
  expect(again?.prompt).toBe(hello);
  await expect(again?.answer).rejects.toBe(refusal);
  again?.forget();
  expect(queue.show("s1")).toBeUndefined();
});

it("keeps a refused prompt to send again once its conversation is gone", async () => {
  const queue = new InitialPrompts(() => "key");
  const errors: unknown[] = [];
  queue.add("s1", hello);
  queue.show("s1")?.release();
  await queue.flush(
    ["s1"],
    async () => {
      throw { code: -32000, message: "sign in first" };
    },
    (error) => errors.push(error),
  );
  expect(errors).toHaveLength(1);
  expect(queue.prompt("s1")).toBe(hello);
});

it("goes on delivering a shown prompt whose answer was lost with the link", async () => {
  const queue = new InitialPrompts(() => "key");
  queue.add("s1", hello);
  const shown = queue.show("s1");
  await queue.flush(["s1"], async () => {
    throw new Error("lost");
  });
  await queue.flush(["s1"], async () => taken);
  expect(await shown?.answer).toBe(taken);
});

it("joins the delivery under way once and sends every other prompt", async () => {
  const queue = new InitialPrompts(() => "key");
  queue.add("s1", hello);
  const shown = queue.show("s1");
  if (!shown) throw new Error("nothing to show");
  const sent: string[] = [];
  const prompt = joinFirst(shown, async ({ idempotencyKey }) => {
    sent.push(idempotencyKey);
    return { messageId: idempotencyKey };
  });
  const joined = prompt({ prompt: hello, idempotencyKey: "a" });
  await prompt({ prompt: [{ type: "text", text: "next" }], idempotencyKey: "b" });
  expect(sent).toEqual(["b"]);
  await queue.flush(["s1"], async () => taken);
  expect(await joined).toBe(taken);
  await prompt({ prompt: hello, idempotencyKey: "c" });
  expect(sent).toEqual(["b", "c"]);
});
