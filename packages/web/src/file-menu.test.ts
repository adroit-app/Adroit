import { describe, expect, it } from "vitest";
import { type FileChoice, type FileRow, rowChoices, treeChoices } from "./file-menu.ts";

const all = { creates: true, operates: true, held: true, starts: true };
const none = { creates: false, operates: false, held: false, starts: false };
const file: FileRow = { directory: false, changed: false, marked: false, marks: 0 };
const directory: FileRow = { ...file, directory: true };

/** The labels, a line before each group after the first. */
const drawn = (choices: FileChoice[]) =>
  choices.flatMap((one) => [...(one.apart ? ["—"] : []), one.label]);
const labelled = (choices: FileChoice[], act: string) => choices.find((one) => one.act === act);

describe("treeChoices", () => {
  it("makes, pastes and reads again", () => {
    expect(drawn(treeChoices(all))).toEqual([
      "New file…",
      "New directory…",
      "—",
      "Paste here",
      "Read again",
    ]);
  });

  it("has nothing to paste until something is copied or cut", () => {
    expect(labelled(treeChoices({ ...all, held: false }), "paste")?.disabled).toBe(true);
    expect(labelled(treeChoices(all), "paste")?.disabled).toBe(false);
  });

  it("only reads again a tree nothing can be done in", () => {
    expect(drawn(treeChoices(none))).toEqual(["Read again"]);
  });
});

describe("rowChoices", () => {
  it("opens a file and does what is done to files", () => {
    expect(drawn(rowChoices(file, all))).toEqual([
      "Open",
      "Open in new tab",
      "—",
      "Mark",
      "Copy",
      "Cut",
      "Copy path",
      "—",
      "Move to the trash…",
    ]);
  });

  it("shows the changes of a changed file", () => {
    expect(drawn(rowChoices({ ...file, changed: true }, all)).slice(0, 4)).toEqual([
      "Open",
      "Open in new tab",
      "Show its changes",
      "—",
    ]);
  });

  it("makes, pastes and starts in a directory", () => {
    expect(drawn(rowChoices(directory, all))).toEqual([
      "New file here…",
      "New directory here…",
      "Paste here",
      "—",
      "New session here",
      "Terminal here",
      "—",
      "Mark",
      "Copy",
      "Cut",
      "Copy path",
      "—",
      "Move to the trash…",
    ]);
  });

  it("says how many it acts on from one of several marked, and one from any other", () => {
    const marked = rowChoices({ ...file, marked: true, marks: 3 }, all);
    expect(labelled(marked, "mark")?.label).toBe("Unmark");
    expect(labelled(marked, "copy")?.label).toBe("Copy 3 marked");
    expect(labelled(marked, "move")?.label).toBe("Cut 3 marked");
    expect(labelled(marked, "trash")?.label).toBe("Move 3 marked to the trash…");
    expect(labelled(rowChoices({ ...file, marks: 3 }, all), "copy")?.label).toBe("Copy");
  });

  it("shows a file and opens a directory in the file manager, where it can be", () => {
    const reveal = (directory: boolean) => (directory ? "Open in Finder" : "Show in Finder");
    expect(drawn(rowChoices(file, { ...none, reveal }))).toEqual([
      "Open",
      "Open in new tab",
      "—",
      "Copy path",
      "Show in Finder",
    ]);
    expect(drawn(rowChoices(directory, { ...none, reveal }))).toEqual([
      "Copy path",
      "Open in Finder",
    ]);
  });

  it("begins with no line where the first group is empty", () => {
    expect(drawn(rowChoices(directory, none))).toEqual(["Copy path"]);
  });
});
