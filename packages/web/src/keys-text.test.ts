import { describe, expect, it } from "vitest";
import { type KeyFile, keyFile } from "./keys.ts";
import { EMPTY } from "./keys-model.ts";
import { writtenKeys } from "./keys-text.ts";

function read(text: string): KeyFile {
  const file = keyFile(text);
  if (typeof file === "string") throw new Error(file);
  return file;
}

describe("writtenKeys", () => {
  it("writes the tables of a file from nothing, global first", () => {
    const text = writtenKeys("", {
      global: { "Ctrl+q w": "window.next" },
      areas: { tree: { "Ctrl+n": "cursor.down", j: "none" } },
    });
    expect(text).toBe(
      '[global]\n"Ctrl+q w" = "window.next"\n\n[tree]\n"Ctrl+n" = "cursor.down"\nj = "none"\n',
    );
  });

  it("changes a binding in place, keeping the comments and the keys as written", () => {
    const before = '# my keys\n\n[tree]\n# down\n"Ctrl+n" = "cursor.down" # mine\nj = "none"\n';
    const text = writtenKeys(before, {
      global: {},
      areas: { tree: { "Ctrl+n": "cursor.up", j: "none" } },
    });
    expect(text).toBe('# my keys\n\n[tree]\n# down\n"Ctrl+n" = "cursor.up" # mine\nj = "none"\n');
  });

  it("takes a binding's line away and adds new ones after the table's last", () => {
    const before = '[tree]\nj = "none"\n\n# the end\n';
    const text = writtenKeys(before, {
      global: {},
      areas: { tree: { k: "none" }, files: { x: "file.trash" } },
    });
    expect(text).toBe('[tree]\nk = "none"\n\n# the end\n\n[files]\nx = "file.trash"\n');
  });

  it("finds a binding written with a later key held with Ctrl", () => {
    const before = '[global]\n"Ctrl+q Ctrl+w" = "window.next"\n';
    const text = writtenKeys(before, { global: { "Ctrl+q w": "window.prev" }, areas: {} });
    expect(text).toBe('[global]\n"Ctrl+q Ctrl+w" = "window.prev"\n');
  });

  it("empties every table on reset, keeping the comments", () => {
    const before = "# mine\n[tree]\n# down\nj = 'none'\n";
    expect(writtenKeys(before, EMPTY)).toBe("# mine\n[tree]\n# down\n");
  });

  it("writes the file afresh when it is not written a line to a binding", () => {
    const before = 'tree = { j = "none" }\n';
    const text = writtenKeys(before, { global: {}, areas: { tree: { k: "none" } } });
    expect(text).toBe('[tree]\nk = "none"\n');
  });

  it("always writes what it is given", () => {
    const wanted: KeyFile = {
      global: { "Mod+\\": "tree.toggle", 'Ctrl+"': "filter" },
      areas: { details: { "1": "none" } },
    };
    expect(read(writtenKeys("[details]\n# one\n", wanted))).toEqual(wanted);
  });
});
