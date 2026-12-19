import { describe, expect, it } from "vitest";
import { answerOf, yesKey } from "./answer-keys.ts";

const pressed = (key: string, more: Partial<Parameters<typeof answerOf>[0]> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  isComposing: false,
  ...more,
});

describe("answering a confirmation by key", () => {
  it("says yes with the first letter of what it offers to do", () => {
    expect(yesKey("Forget")).toBe("f");
    expect(yesKey("Close without saving")).toBe("c");
  });

  it("takes the letter for yes, Caps Lock or not, and Escape for no", () => {
    expect(answerOf(pressed("f"), "f")).toBe("yes");
    expect(answerOf(pressed("F"), "f")).toBe("yes");
    expect(answerOf(pressed("Escape"), "f")).toBe("no");
  });

  it("leaves every other key alone", () => {
    expect(answerOf(pressed("d"), "f")).toBeUndefined();
    expect(answerOf(pressed("Enter"), "f")).toBeUndefined();
  });

  it.each(["ctrlKey", "metaKey", "altKey", "repeat", "isComposing"] as const)(
    "does not take the letter for yes with %s",
    (held) => {
      expect(answerOf(pressed("f", { [held]: true }), "f")).toBeUndefined();
    },
  );
});
