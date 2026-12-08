import { expect, it } from "vitest";
import { namePrompts } from "./session-names.ts";

it("sends the prompt before a later cancel while the name is still being saved", async () => {
  const sent: string[] = [];
  let save!: () => void;
  const saving = new Promise<void>((resolve) => {
    save = resolve;
  });
  const prompt = namePrompts(
    async () => {
      sent.push("prompt");
      return { messageId: "m1" };
    },
    async () => saving,
    () => {},
  );
  const finished = prompt({
    prompt: [{ type: "text", text: "name: Fix the login\nPlease investigate" }],
    idempotencyKey: "x",
  });
  sent.push("cancel");
  expect(sent).toEqual(["prompt", "cancel"]);
  save();
  await finished;
});

it("reports a failed name save without reporting the running prompt as failed", async () => {
  const errors: unknown[] = [];
  const prompt = namePrompts(
    async () => ({ messageId: "m1" }),
    async () => {
      throw new Error("read only");
    },
    (error) => errors.push(error),
  );
  await expect(
    prompt({ prompt: [{ type: "text", text: "name: Work" }], idempotencyKey: "x" }),
  ).resolves.toEqual({ messageId: "m1" });
  expect(errors).toHaveLength(1);
});
