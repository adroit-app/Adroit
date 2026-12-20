import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byUse, keepDrawn, usedWhen } from "./paired-devices.ts";
import type { Peer } from "./settings-pairing.ts";

const peer = (client: string, over: Partial<Peer> = {}): Peer => ({
  client,
  name: "iPhone",
  ...over,
});
const at = (text: string) => new Date(text).getTime();
const NOW = at("2026-12-20T12:00:00");

describe("byUse", () => {
  it("puts the device asking first, then those linked, then the last used, and one never seen last", () => {
    const listed = byUse([
      peer("unknown"),
      peer("old", { linked_ms: 1 }),
      peer("recent", { linked_ms: 2 }),
      peer("linked", { linked: true, linked_ms: 1 }),
      peer("here", { linked: true, yours: true, linked_ms: 1 }),
    ]);
    expect(listed.map((one) => one.client)).toEqual(["here", "linked", "recent", "old", "unknown"]);
  });
});

describe("usedWhen", () => {
  it("says a device is linked now, and when it paired", () => {
    expect(
      usedWhen(
        peer("a", { linked: true, linked_ms: 1, paired_ms: at("2026-11-02T09:00:00") }),
        NOW,
      ),
    ).toBe("Linked now · Paired Nov 2, 2026");
  });

  it("says how long ago one was linked, and the day once that is long", () => {
    const last = (text: string) => usedWhen(peer("a", { linked_ms: at(text) }), NOW);
    expect(last("2026-12-20T11:59:30")).toBe("Last linked just now");
    expect(last("2026-12-20T11:59:00")).toBe("Last linked 1 minute ago");
    expect(last("2026-12-20T09:00:00")).toBe("Last linked 3 hours ago");
    expect(last("2026-12-18T12:00:00")).toBe("Last linked 2 days ago");
    expect(last("2026-12-01T12:00:00")).toBe("Last linked on Dec 1, 2026");
  });

  it("tells one that paired and never linked from one nothing is known of", () => {
    expect(usedWhen(peer("a", { paired_ms: at("2026-11-02T09:00:00") }), NOW)).toBe(
      "Never linked since it paired · Paired Nov 2, 2026",
    );
    expect(usedWhen(peer("a"), NOW)).toBe("Not known when it last linked");
  });
});

describe("keepDrawn", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const following = (read: () => Promise<string>, shown = () => true) => {
    const drawn: string[] = [];
    const again = keepDrawn("linked", 1000, {
      read,
      tells: (answer) => answer,
      draw: (answer) => drawn.push(answer),
      shown,
    });
    return { drawn, again };
  };

  it("draws what changed since, and leaves alone what did not", async () => {
    let answer = "linked";
    const { drawn } = following(async () => answer);

    await vi.advanceTimersByTimeAsync(3000);
    expect(drawn).toEqual(["linked"]);

    answer = "last linked just now";
    await vi.advanceTimersByTimeAsync(1000);
    expect(drawn).toEqual(["linked", "last linked just now"]);
  });

  it("stops reading once it is no longer shown", async () => {
    let reads = 0;
    let shown = true;
    following(
      async () => `${++reads}`,
      () => shown,
    );
    await vi.advanceTimersByTimeAsync(1000);
    shown = false;
    await vi.advanceTimersByTimeAsync(5000);

    expect(reads).toBe(1);
  });

  it("drops an answer that comes after one asked for later", async () => {
    const answers: ((answer: string) => void)[] = [];
    const { drawn, again } = following(() => new Promise((answer) => answers.push(answer)));
    await vi.advanceTimersByTimeAsync(1000);
    again();
    answers[1]?.("forgotten");
    await vi.advanceTimersByTimeAsync(0);
    answers[0]?.("still listed");
    await vi.advanceTimersByTimeAsync(0);

    expect(drawn).toEqual(["linked", "forgotten"]);
  });
});
