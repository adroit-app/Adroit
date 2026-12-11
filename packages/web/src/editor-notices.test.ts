import { describe, expect, it } from "vitest";
import type { EditorFrame } from "./editor-frame.ts";
import { EditorNotices } from "./editor-notices.ts";

const frame: EditorFrame = {
  lines: [{ text: "hi" }],
  cursor: null,
  mode: "insert",
  popup: null,
  cmdline: null,
  message: null,
};

const quiet = { draw() {}, act() {} };

describe("what editors tell the page", () => {
  it("reaches the editor it is about: a draw drawn, an action done, a word completed", () => {
    const notices = new EditorNotices();
    const drawn: EditorFrame[] = [];
    const done: string[] = [];
    const words: string[] = [];
    const id = notices.add({
      draw: (one) => drawn.push(one),
      act: (action) => done.push(action),
      complete: (word, column) => words.push(`${word}@${column}`),
    });
    notices.add({ draw: () => expect.fail("another"), act: () => expect.fail("another") });

    notices.told({ editor: id, draw: frame });
    notices.told({ editor: id, act: "prompt.send" });
    notices.told({ editor: id, complete: { word: "/re", column: 7 } });

    expect(drawn).toEqual([frame]);
    expect(done).toEqual(["prompt.send"]);
    expect(words).toEqual(["/re@7"]);
  });

  it("drops what is about an editor let go or never opened", () => {
    const notices = new EditorNotices();
    const id = notices.add({ draw: () => expect.fail("let go"), act: () => expect.fail("let go") });
    notices.remove(id);

    notices.told({ editor: id, draw: frame });
    notices.told({ editor: "e99", act: "prompt.send" });
  });

  it("names each editor afresh", () => {
    const notices = new EditorNotices();
    expect(notices.add(quiet)).not.toBe(notices.add(quiet));
  });
});

describe("editors named in two windows", () => {
  it("are named apart, as one shell tells both windows of all of them", () => {
    expect(new EditorNotices().add(quiet)).not.toBe(new EditorNotices().add(quiet));
  });
});
