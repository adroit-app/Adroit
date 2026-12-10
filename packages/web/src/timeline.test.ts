import { describe, expect, it } from "vitest";
import { elapsed, readTimeline } from "./timeline.ts";

describe("a retained timeline", () => {
  it("reads a reply across Link message boundaries and releases its stream", async () => {
    const pieces = ['{"op":"timeline","tr', 'ees":[]}\n'];
    let closed = false;
    let request: unknown;
    const trees = await readTimeline(
      {
        sendJson: async (value) => {
          request = value;
        },
        finish() {},
        recv: async () => {
          const text = pieces.shift();
          return text === undefined ? undefined : new TextEncoder().encode(text);
        },
        close() {
          closed = true;
        },
      },
      "abcd",
    );
    expect(trees).toEqual([]);
    expect(request).toEqual({ op: "read", session: "abcd" });
    expect(closed).toBe(true);
  });
  it("stops the elapsed time at completion and never shows negative clock adjustments", () => {
    expect(elapsed({ started_ms: 1000, ended_ms: null }, 66000)).toBe("1m 5s");
    expect(elapsed({ started_ms: 1000, ended_ms: 61000 }, 999999)).toBe("1m 0s");
    expect(elapsed({ started_ms: 999999, ended_ms: null }, 1000)).toBe("0s");
  });
});
