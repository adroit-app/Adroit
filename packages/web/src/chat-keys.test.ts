import { describe, expect, it } from "vitest";
import { chatStep } from "./chat-keys.ts";
import { keyFile } from "./keys.ts";

describe("moving between a session's prompt and its transcript", () => {
  it("starts reading from the prompt with keys a keys.toml binds", () => {
    expect(chatStep("chat.read", "input")).toBe("transcript");
    expect(chatStep("chat.read", "transcript")).toBe("transcript");
    expect(keyFile('[global]\n"Ctrl+q v" = "chat.read"')).not.toBeTypeOf("string");
  });
  it("goes up from the prompt to the transcript above it", () => {
    expect(chatStep("pane.up", "input")).toBe("transcript");
  });

  it("goes down from the transcript to the prompt below it", () => {
    expect(chatStep("pane.down", "transcript")).toBe("input");
  });

  it("leaves other moves to the panes", () => {
    expect(chatStep("pane.down", "input")).toBeUndefined();
    expect(chatStep("pane.up", "transcript")).toBeUndefined();
    expect(chatStep("pane.left", "input")).toBeUndefined();
    expect(chatStep("pane.up", undefined)).toBeUndefined();
  });
});
