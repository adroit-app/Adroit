import { expect, it, vi } from "vitest";
import { pairWhenAccepted } from "./pairing-attempt.ts";

it("hides the code while closed and exposes it only when the server queues the request", async () => {
  const states: string[] = [];
  let attempts = 0;
  const pair = vi.fn(async (queued: () => void) => {
    attempts++;
    if (attempts === 1) throw new Error("the server is not accepting pairing requests");
    queued();
    return "server";
  });
  expect(
    await pairWhenAccepted(
      pair,
      (state) => states.push(state),
      () => false,
      async () => {},
    ),
  ).toBe("server");
  expect(states).toEqual(["connecting", "closed", "queued"]);
});

it("does not leave a stale code visible while the queue is full", async () => {
  let back = false;
  const states: string[] = [];
  const pair = async () => {
    throw new Error("the server has too many pairing requests waiting");
  };
  expect(
    await pairWhenAccepted(
      pair,
      (state) => states.push(state),
      () => back,
      async () => {
        back = true;
      },
    ),
  ).toBeUndefined();
  expect(states).toEqual(["connecting", "busy"]);
});
