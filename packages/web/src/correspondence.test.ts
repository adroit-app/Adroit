import { describe, expect, it } from "vitest";
import { readCorrespondence } from "./correspondence.ts";

function channel(parts: string[]) {
  const sent: unknown[] = [];
  let closed = false;
  return {
    sent,
    get closed() {
      return closed;
    },
    sendJson: async (value: unknown) => {
      sent.push(value);
    },
    finish() {},
    recv: async () => {
      const text = parts.shift();
      return text === undefined ? undefined : new TextEncoder().encode(text);
    },
    close() {
      closed = true;
    },
  };
}

describe("correspondence pages", () => {
  it("reads one complete reply across Link message boundaries and closes its stream", async () => {
    const stream = channel(['{"op":"messages","mes', 'sages":[],"next":20}\n']);
    expect(await readCorrespondence(stream, "abcd", 10)).toEqual({ messages: [], next: 20 });
    expect(stream.sent).toEqual([{ op: "list", session: "abcd", after: 10 }]);
    expect(stream.closed).toBe(true);
  });
  it("does not present truncated data as an empty history", async () => {
    const stream = channel(['{"op":"messages"']);
    await expect(readCorrespondence(stream, "abcd")).rejects.toThrow("ended");
    expect(stream.closed).toBe(true);
  });
  it("keeps a refused read visible instead of hiding it as an empty history", async () => {
    const stream = channel(['{"op":"refused","reason":"no such conversation"}\n']);
    await expect(readCorrespondence(stream, "missing")).rejects.toThrow("no such conversation");
    expect(stream.closed).toBe(true);
  });
});
