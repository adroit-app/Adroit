import { describe, expect, it } from "vitest";
import { CHAT_SCALES, keepChatScale, keptChatScale, pinched } from "./pinch.ts";

describe("the size a pinch leads to", () => {
  it("grows and shrinks as the fingers part and close, from the size it began at", () => {
    expect(pinched(1.2, 1.5, CHAT_SCALES)).toBe(1.8);
    expect(pinched(1.2, 0.75, CHAT_SCALES)).toBe(0.9);
  });

  it("holds still while the fingers barely move", () => {
    expect(pinched(1.2, 1.01, CHAT_SCALES)).toBe(1.2);
  });

  it("stays readable at either end", () => {
    expect(pinched(1.2, 10, CHAT_SCALES)).toBe(2.4);
    expect(pinched(1.2, 0.1, CHAT_SCALES)).toBe(0.8);
  });
});

describe("the size of the conversation's text", () => {
  const storage = (kept?: string) => {
    const values = new Map(kept === undefined ? [] : [["adroit.chat-scale", kept]]);
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
  };

  it("is kept", () => {
    const keep = storage();
    keepChatScale(keep, 1.5);
    expect(keptChatScale(keep)).toBe(1.5);
  });

  it("is the page's own until one is chosen, or when what is kept is no size", () => {
    expect(keptChatScale(storage())).toBeUndefined();
    expect(keptChatScale(storage("large"))).toBeUndefined();
    expect(keptChatScale(storage("40"))).toBeUndefined();
  });
});
