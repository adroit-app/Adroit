import { describe, expect, it } from "vitest";
import { shownFile, textKey, textsGone } from "./file-views.ts";
import type { Resource } from "./layout.ts";

const viewer = { kind: "file", machine: "m", path: "/a.md" } as const;
const editor: Resource = { kind: "edit", machine: "m", path: "/a.md" };
const neovim: Resource = { kind: "terminal", machine: "home", id: "nvim" };
const helix: Resource = { kind: "terminal", machine: "home", id: "hx" };
const other: Resource = { kind: "file", machine: "m", path: "/b.md" };

describe("a file opened again", () => {
  it("is shown where it is, in its viewer or an editor", () => {
    expect(shownFile(viewer, [neovim], [other, viewer])).toEqual(viewer);
    expect(shownFile(viewer, [], [other, editor])).toEqual(editor);
    expect(shownFile(viewer, [helix, neovim], [other, neovim])).toEqual(neovim);
  });

  it("is opened afresh where nothing shows it, though its editor runs", () => {
    expect(shownFile(viewer, [neovim], [other])).toBeUndefined();
    expect(shownFile(viewer, [], [neovim])).toBeUndefined();
  });
});

describe("the text written in Adroit's own editor", () => {
  it("is the same in the file's viewer and editor", () => {
    expect(textKey(viewer)).toBe(textKey(editor));
    expect(textKey(viewer)).not.toBe(textKey(other));
    expect(textKey(neovim)).toBeUndefined();
  });

  it("goes with the last view of the file", () => {
    expect(textsGone([viewer, editor, other], [editor])).toEqual([]);
    expect(textsGone([viewer, editor, other], [viewer])).toEqual([]);
    expect(textsGone([viewer, editor, other], [viewer, editor])).toEqual([textKey(viewer)]);
    expect(textsGone([viewer, neovim], [neovim])).toEqual([]);
  });
});
