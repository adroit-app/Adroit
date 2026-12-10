import { expect, it } from "vitest";
import { requestPolicy } from "./requests.ts";

it("surfaces a refused user policy change and closes its stream", async () => {
  let closed = false;
  let sent: unknown;
  const reply = requestPolicy(
    {
      sendJson: async (request) => {
        sent = request;
      },
      finish() {},
      recv: async () =>
        new TextEncoder().encode('{"op":"refused","reason":"Settings are unavailable"}\n'),
      close() {
        closed = true;
      },
    },
    { op: "configure", session: "abcd", key: "requests", value: false },
  );
  await expect(reply).rejects.toThrow("Settings are unavailable");
  expect(sent).toEqual({ op: "configure", session: "abcd", key: "requests", value: false });
  expect(closed).toBe(true);
});
