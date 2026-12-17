import { describe, expect, it } from "vitest";
import { focusMode } from "./focus-mode.ts";

describe("the footer's focused mode", () => {
  it("names the focused area rather than calling every area Normal", () => {
    expect(focusMode("tree").name).toBe("TREE");
    expect(focusMode("details").name).toBe("DETAILS");
    expect(focusMode("files").name).toBe("FILES");
    expect(focusMode("content", undefined, true).name).toBe("CHAT");
    expect(focusMode("content").name).toBe("NORMAL");
    expect(focusMode("terminal").name).toBe("TERMINAL");
  });

  it("takes the prompt's current Neovim mode, including changes without a key or focus event", () => {
    for (const mode of ["normal", "insert", "visual", "replace", "cmdline", "operator"])
      expect(focusMode("prompt", mode).name).toBe(
        mode === "cmdline" ? "COMMAND" : mode.toUpperCase(),
      );
    expect(focusMode("prompt").name).toBe("INSERT");
  });

  it("does not carry a background editor's mode into another area", () => {
    expect(focusMode("tree", "insert").name).toBe("TREE");
    expect(focusMode("content", "visual", true).name).toBe("CHAT");
  });
});
