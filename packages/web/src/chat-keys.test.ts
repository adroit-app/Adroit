import { describe, expect, it } from "vitest";
import { chatStep } from "./chat-keys.ts";
import { Keys, keyFile } from "./keys.ts";

describe("moving between a session's prompt and its transcript", () => {
  it("starts reading from the prompt with the legacy console read sequence", () => {
    const keys = new Keys();
    expect(keys.press("Ctrl+q", "prompt")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("[", "prompt")).toEqual({ run: "chat.read" });
    expect(chatStep("chat.read", "input")).toBe("transcript");
    expect(chatStep("chat.read", "transcript")).toBe("transcript");
    expect(keyFile('[global]\n"Ctrl+q v" = "chat.read"')).not.toBeTypeOf("string");
  });
  it("goes up from the prompt to the transcript above it", () => {
    expect(chatStep("window.up", "input")).toBe("transcript");
  });

  it("goes down from the transcript to the prompt below it", () => {
    expect(chatStep("window.down", "transcript")).toBe("input");
  });

  it("leaves other moves to the panes", () => {
    expect(chatStep("window.down", "input")).toBeUndefined();
    expect(chatStep("window.up", "transcript")).toBeUndefined();
    expect(chatStep("window.left", "input")).toBeUndefined();
    expect(chatStep("window.up", undefined)).toBeUndefined();
  });
});
