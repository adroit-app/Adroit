import type { Entry } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { transcriptText } from "./transcript-text.ts";

const text = (value: string) => ({ type: "text" as const, text: value });

const tool = (title: string, status: "completed" | "failed"): Entry => ({
  kind: "tool",
  id: title,
  title,
  name: null,
  toolKind: "read",
  status,
  content: [],
  locations: [],
  rawInput: null,
  rawOutput: null,
});

describe("a conversation as text to read", () => {
  it("heads what each speaker says, once while the same one goes on", () => {
    const entries: Entry[] = [
      { kind: "user", id: "u1", content: [text("Fix the bug")] },
      { kind: "agent", id: "a1", content: [text("Looking.")] },
      { kind: "agent", id: "a2", content: [text("Fixed it.")] },
    ];

    expect(transcriptText(entries)).toBe(
      "## You\n\nFix the bug\n\n## Agent\n\nLooking.\n\nFixed it.",
    );
  });

  it("quotes thoughts, lists tools with how they went, and tells notices", () => {
    const entries: Entry[] = [
      { kind: "thought", id: "t1", content: [text("Maybe the parser.\nOr the lexer.")] },
      tool("Read src/parse.rs", "completed"),
      tool("Run tests", "failed"),
      {
        kind: "notice",
        id: "n1",
        severity: "warning",
        title: "Rate limited",
        description: "Retrying",
      },
    ];

    expect(transcriptText(entries)).toBe(
      "## Agent\n\n> Maybe the parser.\n> Or the lexer.\n\n- Read src/parse.rs (completed)\n- Run tests (failed)\n\nRate limited: Retrying",
    );
  });

  it("names a link and an image it cannot show as text, and leaves out a thought only counted", () => {
    const entries: Entry[] = [
      {
        kind: "user",
        id: "u1",
        content: [
          text("See"),
          { type: "resource_link", uri: "file:///w/a.rs", name: "a.rs" },
          { type: "image", data: "", mimeType: "image/png" },
        ],
      },
      { kind: "thought", id: "t1", content: [], tally: true, thinkingTokens: 30 },
    ];

    expect(transcriptText(entries)).toBe("## You\n\nSee\nfile:///w/a.rs\n[image]");
  });
});
