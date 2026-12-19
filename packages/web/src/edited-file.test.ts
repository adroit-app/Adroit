import { expect, it } from "vitest";
import { EditedFile, type Saved, type TextFiles } from "./edited-file.ts";

/** A disk that writes as the machine does: never over what it was not told is there. */
function disk(files: Record<string, string>) {
  const held = new Map(Object.entries(files));
  const of: TextFiles = {
    read: async (path) => held.get(path) ?? "",
    write: async (path, text, over): Promise<Saved> => {
      if (over !== undefined && (held.get(path) ?? null) !== over) return { op: "changed" };
      held.set(path, text);
      return { op: "saved" };
    },
  };
  return { held, of };
}

it("is unsaved once typed in, and saved once written", async () => {
  const { held, of } = disk({ "/w/a.md": "one" });
  const file = new EditedFile(of, "/w", "/w/a.md", "one");
  expect(file.unsaved).toBe(false);
  file.type("two");
  expect([file.unsaved, file.standing.at]).toEqual([true, "modified"]);
  await file.save();
  expect([file.unsaved, file.standing.at, held.get("/w/a.md")]).toEqual([false, "saved", "two"]);
});

it("is as it was read once what was typed is taken back", () => {
  const file = new EditedFile(disk({}).of, "/w", "/w/a.md", "one");
  file.type("two");
  file.type("one");
  expect([file.unsaved, file.standing.at]).toEqual([false, "saved"]);
});

it("leaves a file changed since it was read, until told which to keep", async () => {
  const { held, of } = disk({ "/w/a.md": "one" });
  const file = new EditedFile(of, "/w", "/w/a.md", "one");
  file.type("mine");
  held.set("/w/a.md", "theirs");
  await file.save();
  expect([file.standing.at, held.get("/w/a.md")]).toEqual(["changed", "theirs"]);
  file.type("mine too");
  expect(file.standing.at).toBe("changed");
  await file.save(undefined, true);
  expect([file.standing.at, held.get("/w/a.md")]).toEqual(["saved", "mine too"]);

  file.type("again");
  held.set("/w/a.md", "theirs");
  await file.save();
  await file.reload();
  expect([file.text, file.unsaved, file.standing.at]).toEqual(["theirs", false, "saved"]);
});

it("names a new file as it is first saved, and writes over none", async () => {
  const { held, of } = disk({ "/w/taken.md": "kept" });
  const file = new EditedFile(of, "/w");
  file.type("note");
  await file.save(" ");
  expect(file.standing).toEqual({ at: "failed", reason: "Name the file first" });
  await file.save("taken.md");
  expect([file.standing.at, file.path, held.get("/w/taken.md")]).toEqual([
    "failed",
    undefined,
    "kept",
  ]);
  await file.save("note.md");
  expect([file.standing.at, file.path, held.get("/w/note.md")]).toEqual([
    "saved",
    "/w/note.md",
    "note",
  ]);
});

it("keeps what is typed while it is being saved", async () => {
  let written = (_: Saved) => {};
  const file = new EditedFile(
    { read: async () => "", write: () => new Promise((done) => (written = done)) },
    "/w",
    "/w/a.md",
    "one",
  );
  file.type("two");
  const saving = file.save();
  file.type("three");
  written({ op: "saved" });
  await saving;
  expect([file.text, file.unsaved, file.standing.at]).toEqual(["three", true, "modified"]);
});

it("says why it could not be saved, with what was typed kept", async () => {
  const file = new EditedFile(
    { read: async () => "", write: async () => Promise.reject(new Error("not linked")) },
    "/w",
    "/w/a.md",
    "one",
  );
  file.type("two");
  await file.save();
  expect(file.standing).toEqual({ at: "failed", reason: "not linked" });
  expect([file.text, file.unsaved]).toEqual(["two", true]);
});

it("tells each view of it what another typed and how a save went", async () => {
  const file = new EditedFile(
    { read: async () => "", write: async () => ({ op: "saved" }) },
    "/w",
    "/w/a.md",
    "one",
  );
  const seen: [string, string][] = [];
  const stop = file.watch(() => seen.push([file.text, file.standing.at]));
  file.type("two");
  await file.save();
  stop();
  file.type("three");
  expect(seen).toEqual([
    ["two", "modified"],
    ["two", "saving"],
    ["two", "saved"],
  ]);
});

it("keeps what is typed while the disk's is taken, and asks again", async () => {
  let read: (text: string) => void = () => {};
  const file = new EditedFile(
    { read: () => new Promise((done) => (read = done)), write: async () => ({ op: "changed" }) },
    "/w",
    "/w/a.md",
    "old",
  );
  file.type("mine");
  await file.save();
  const taking = file.reload();
  file.type("mine, and more");
  read("theirs");
  await taking;
  expect([file.text, file.unsaved, file.standing.at]).toEqual(["mine, and more", true, "changed"]);
});
