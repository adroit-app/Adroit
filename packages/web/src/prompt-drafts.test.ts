import { describe, expect, it } from "vitest";
import { bindPromptDraft, PromptDrafts } from "./prompt-drafts.ts";

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe("unfinished prompt text", () => {
  it("survives a reload without changing whitespace or Japanese text", () => {
    const disk = storage();
    const text = "  未送信の下書き\n\nsecond line  \n";
    expect(new PromptDrafts(disk).put("machine", "session", text)).toBe(true);
    expect(new PromptDrafts(disk).get("machine", "session")).toBe(text);
  });
  it("belongs to both the machine and conversation without delimiter collisions", () => {
    const drafts = new PromptDrafts(storage());
    drafts.put("one:two", "three", "first");
    drafts.put("one", "two:three", "second");
    expect(drafts.get("one:two", "three")).toBe("first");
    expect(drafts.get("one", "two:three")).toBe("second");
    expect(drafts.get("another", "three")).toBeUndefined();
  });
  it("removes sent or cleared text instead of restoring it after a reload", () => {
    const disk = storage();
    const drafts = new PromptDrafts(disk);
    drafts.put("machine", "session", "sent text");
    expect(drafts.put("machine", "session", "")).toBe(true);
    expect(drafts.get("machine", "session")).toBe("");
    expect(new PromptDrafts(disk).get("machine", "session")).toBeUndefined();
    expect(disk.values.size).toBe(0);
  });
  it("keeps the current window's text when browser storage is unavailable", () => {
    const disk = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const drafts = new PromptDrafts(disk);
    expect(drafts.get("machine", "session")).toBeUndefined();
    expect(drafts.put("machine", "session", "still here")).toBe(false);
    expect(drafts.get("machine", "session")).toBe("still here");
    expect(drafts.put("machine", "session", "")).toBe(false);
    expect(drafts.get("machine", "session")).toBe("");
  });
  it("ignores malformed or future stored values without deleting them", () => {
    for (const value of [
      "unfinished JSON",
      "null",
      '{"version":2,"text":"future"}',
      '{"version":1,"text":17}',
    ]) {
      const disk = storage();
      new PromptDrafts(disk).put("machine", "session", "original");
      const key = [...disk.values.keys()][0];
      if (key === undefined) throw new Error("the fixture must contain a stored draft");
      disk.values.set(key, value);
      expect(new PromptDrafts(disk).get("machine", "session")).toBeUndefined();
      expect(disk.values.get(key)).toBe(value);
    }
  });
});

class Composer extends EventTarget {
  #text = "";
  get draft() {
    return this.#text;
  }
  set draft(text: string) {
    if (text === this.#text) return;
    this.#text = text;
    this.dispatchEvent(new Event("draft-change"));
  }
}

describe("keeping a public composer draft", () => {
  it("restores before listening and records later changes including a successful send's clear", () => {
    const drafts = new PromptDrafts(storage());
    drafts.put("machine", "one", "restored 日本語\n");
    const composer = new Composer();
    const kept = bindPromptDraft(composer, drafts, "machine", "one");
    expect(composer.draft).toBe("restored 日本語\n");
    composer.draft = "new text";
    expect(drafts.get("machine", "one")).toBe("new text");
    composer.draft = "";
    expect(drafts.get("machine", "one")).toBe("");
    kept.close();
  });
  it("changes the destination without writing an old conversation's text into a different one", () => {
    const drafts = new PromptDrafts(storage());
    drafts.put("machine", "two", "second draft");
    const composer = new Composer();
    const kept = bindPromptDraft(composer, drafts, "machine", "one");
    composer.draft = "first draft";
    kept.retarget("two");
    expect(composer.draft).toBe("second draft");
    composer.draft = "second edited";
    expect(drafts.get("machine", "one")).toBe("first draft");
    expect(drafts.get("machine", "two")).toBe("second edited");
    kept.close();
  });
  it("carries a native continuation's text only when asked and keeps an existing destination draft", () => {
    const drafts = new PromptDrafts(storage());
    const composer = new Composer();
    const kept = bindPromptDraft(composer, drafts, "machine", "one");
    composer.draft = "continuing text";
    kept.retarget("continued", true);
    expect(composer.draft).toBe("continuing text");
    expect(drafts.get("machine", "continued")).toBe("continuing text");
    drafts.put("machine", "another", "already there");
    kept.retarget("another", true);
    expect(composer.draft).toBe("already there");
    kept.close();
  });
  it("closing a stale view never overwrites newer text and detaches its writer", () => {
    const drafts = new PromptDrafts(storage());
    const composer = new Composer();
    const kept = bindPromptDraft(composer, drafts, "machine", "one");
    composer.draft = "old view";
    drafts.put("machine", "one", "newer view");
    kept.close();
    composer.draft = "detached";
    kept.close();
    expect(drafts.get("machine", "one")).toBe("newer view");
  });
  it("shows one conversation's text in every composer open on it, so sending in one clears none unseen", () => {
    const disk = storage();
    const drafts = new PromptDrafts(disk);
    const left = new Composer();
    const right = new Composer();
    const other = new Composer();
    const keptLeft = bindPromptDraft(left, drafts, "machine", "one");
    const keptRight = bindPromptDraft(right, drafts, "machine", "one");
    const keptOther = bindPromptDraft(other, drafts, "machine", "two");
    left.draft = "written on the left";
    expect(right.draft).toBe("written on the left");
    expect(other.draft).toBe("");
    right.draft = "";
    expect(left.draft).toBe("");
    keptRight.close();
    left.draft = "after the right closed";
    expect(right.draft).toBe("");
    expect(new PromptDrafts(disk).get("machine", "one")).toBe("after the right closed");
    keptLeft.retarget("two");
    other.draft = "second conversation";
    expect(left.draft).toBe("second conversation");
    keptLeft.close();
    keptOther.close();
  });
});

describe("unfinished prompt text of a conversation that moved to another environment", () => {
  it("goes with it, and is no longer kept where it was", () => {
    const disk = storage();
    new PromptDrafts(disk).put("machine", "session", "half written");

    new PromptDrafts(disk).move("machine", "machine@work", "session");

    const drafts = new PromptDrafts(disk);
    expect(drafts.get("machine@work", "session")).toBe("half written");
    expect(drafts.get("machine", "session")).toBeUndefined();
  });
  it("does not replace text already written for it where it went", () => {
    const drafts = new PromptDrafts(storage());
    drafts.put("machine", "session", "older");
    drafts.put("machine@work", "session", "newer");

    drafts.move("machine", "machine@work", "session");

    expect(drafts.get("machine@work", "session")).toBe("newer");
  });
});
