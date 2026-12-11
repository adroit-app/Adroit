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

describe("what editors tell the page", () => {
  it("reaches the editor it is about, a draw drawn and an action done", () => {
    const notices = new EditorNotices();
    const drawn: EditorFrame[] = [];
    const done: string[] = [];
    const id = notices.add({ draw: (one) => drawn.push(one) }, (action) => done.push(action));
    notices.add({ draw: () => expect.fail("another editor") }, () => expect.fail("another"));

    notices.told({ editor: id, draw: frame });
    notices.told({ editor: id, act: "prompt.send" });

    expect(drawn).toEqual([frame]);
    expect(done).toEqual(["prompt.send"]);
  });

  it("drops what is about an editor let go or never opened", () => {
    const notices = new EditorNotices();
    const id = notices.add({ draw: () => expect.fail("let go") }, () => expect.fail("let go"));
    notices.remove(id);

    notices.told({ editor: id, draw: frame });
    notices.told({ editor: "e99", act: "prompt.send" });
  });

  it("names each editor afresh", () => {
    const notices = new EditorNotices();
    const first = notices.add({ draw() {} }, () => {});
    const second = notices.add({ draw() {} }, () => {});
    expect(first).not.toBe(second);
  });
});

describe("editors named in two windows", () => {
  it("are named apart, as one shell tells both windows of all of them", () => {
    const one = new EditorNotices().add({ draw() {} }, () => {});
    const other = new EditorNotices().add({ draw() {} }, () => {});
    expect(one).not.toBe(other);
  });
});
