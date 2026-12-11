import type { CompletionItem } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { EditorCompletion } from "./editor-completion.ts";

const review: CompletionItem = {
  label: "/review",
  insertText: "/review",
  detail: "Review the change",
  kind: "command",
};
const src: CompletionItem = {
  label: "src/",
  insertText: "@src/",
  kind: "directory",
  uri: "file:///w/src",
};

describe("completing a word written in the editor", () => {
  it("offers what the providers of the word's trigger answer for the rest of it", async () => {
    const asked: string[] = [];
    const completion = new EditorCompletion(
      async (trigger, query) => {
        asked.push(`${trigger}|${query}`);
        return [review];
      },
      () => ["/", "@"],
    );

    expect(await completion.offer("/re", 7)).toEqual({
      op: "offer",
      word: "/re",
      column: 7,
      items: [{ word: "/review ", abbr: "/review", menu: "Review the change" }],
    });
    expect(asked).toEqual(["/|re"]);
  });

  it("leaves a directory open, for completing to go on inside it", async () => {
    const completion = new EditorCompletion(
      async () => [src],
      () => ["@"],
    );

    expect((await completion.offer("@s", 0))?.items).toEqual([
      { word: "@src/", abbr: "src/", menu: "directory" },
    ]);
  });

  it("offers nothing for a word no trigger starts, or that nothing completes", async () => {
    const completion = new EditorCompletion(
      async () => [],
      () => ["/"],
    );

    expect(await completion.offer("#x", 0)).toBeUndefined();
    expect(await completion.offer("/zz", 0)).toBeUndefined();
  });

  it("asks with the longest trigger the word starts with", async () => {
    const asked: string[] = [];
    const completion = new EditorCompletion(
      async (trigger, query) => {
        asked.push(`${trigger}|${query}`);
        return [];
      },
      () => ["$", "$$"],
    );

    await completion.offer("$$main", 0);

    expect(asked).toEqual(["$$|main"]);
  });

  it("drops an offer a later word overtook", async () => {
    let answer: (items: CompletionItem[]) => void = () => {};
    const completion = new EditorCompletion(
      (_trigger, query) =>
        query === "r" ? new Promise((done) => (answer = done)) : Promise.resolve([review]),
      () => ["/"],
    );

    const first = completion.offer("/r", 0);
    const second = await completion.offer("/re", 0);
    answer([review]);

    expect(await first).toBeUndefined();
    expect(second?.word).toBe("/re");
  });

  it("sends a resource for each offered item still written", async () => {
    const completion = new EditorCompletion(
      async () => [src, review],
      () => ["@"],
    );
    await completion.offer("@s", 0);

    expect(completion.resources("look at @src/ please")).toHaveLength(1);
    expect(completion.resources("nothing named")).toEqual([]);
  });
});

describe("the resources sent beside a prompt", () => {
  const file = (name: string): CompletionItem => ({
    label: name,
    insertText: `@${name}`,
    kind: "file",
    uri: `file:///w/${name}`,
  });

  it("are of the items written whole, not of one another written inside", async () => {
    const completion = new EditorCompletion(
      async () => [file("foo"), file("foobar")],
      () => ["@"],
    );
    await completion.offer("@f", 0);

    expect(completion.resources("see @foobar now")).toEqual([
      expect.objectContaining({ uri: "file:///w/foobar" }),
    ]);
    expect(completion.resources("@foo")).toEqual([
      expect.objectContaining({ uri: "file:///w/foo" }),
    ]);
  });
});
