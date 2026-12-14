import type { ContentBlock } from "@adroit-app/chat-core";
import { expect, it } from "vitest";
import { InitialPrompts } from "./initial-prompts.ts";

const hello: ContentBlock[] = [{ type: "text", text: "hello" }];

it("delivers the first prompt once readiness arrives without opening a view", async () => {
  const queue = new InitialPrompts(() => "key");
  const sent: unknown[] = [];
  let finish = () => {};
  const send = async (...args: unknown[]) => {
    sent.push(args);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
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
  });
  expect(sent).toEqual([["s1", prompt, "key"]]);
});

it("keeps nothing for a session started with no prompt", async () => {
  const queue = new InitialPrompts(() => "key");
  const sent: unknown[] = [];
  queue.add("s1", []);
  await queue.flush(["s1"], async (...args) => {
    sent.push(args);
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
  });
  expect(errors).toHaveLength(1);
  expect(sent).toEqual([["s1", hello, "stable-key"]]);
});
