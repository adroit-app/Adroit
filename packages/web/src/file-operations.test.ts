import { describe, expect, it } from "vitest";
import {
  chosenPaths,
  leftToMove,
  toggledMark,
  transferNotice,
  trashNotice,
} from "./file-operations.ts";

describe("chosenPaths", () => {
  it("takes every one marked in place of the one selected", () => {
    const selected = { path: "/w/a.md", directory: false };
    expect(chosenPaths(new Set(), selected)).toEqual(["/w/a.md"]);
    expect(chosenPaths(new Set(["/w/b", "/w/c.md"]), selected)).toEqual(["/w/b", "/w/c.md"]);
    expect(chosenPaths(new Set())).toEqual([]);
  });
});

describe("toggledMark", () => {
  it("marks a path or unmarks it, leaving the others", () => {
    const marked = toggledMark(new Set(["/w/a"]), "/w/b");
    expect([...marked]).toEqual(["/w/a", "/w/b"]);
    expect([...toggledMark(marked, "/w/a")]).toEqual(["/w/b"]);
  });
});

describe("transferNotice", () => {
  it("says how many were copied or moved, and names those skipped", () => {
    expect(
      transferNotice({ op: "transferred", paths: ["/w/d/a.md", "/w/d/b"], skipped: [] }, false),
    ).toBe("Copied 2 into /w/d");
    expect(transferNotice({ op: "transferred", paths: ["/w/d/a.md"], skipped: [] }, true)).toBe(
      "Moved a.md into /w/d",
    );
    expect(
      transferNotice({ op: "transferred", paths: [], skipped: ["/w/a.md", "/w/日本語.md"] }, false),
    ).toBe("Nothing copied: a.md, 日本語.md are taken there already");
    expect(
      transferNotice({ op: "transferred", paths: ["/w/d/b"], skipped: ["/w/a.md"] }, true),
    ).toBe("Moved b into /w/d; a.md is taken there already");
  });

  it("names what could not be done, and why", () => {
    expect(
      transferNotice(
        {
          op: "transferred",
          paths: ["/w/d/b"],
          skipped: [],
          failed: [{ path: "/w/pipe", reason: "it is neither a file, a directory nor a link" }],
        },
        false,
      ),
    ).toBe("Copied b into /w/d; pipe: it is neither a file, a directory nor a link");
  });

  it("says what stays on the machine it was moved from", () => {
    expect(
      transferNotice(
        {
          op: "transferred",
          paths: ["/w/d/a.md"],
          skipped: [],
          kept: [{ path: "/w/a.md", reason: "no trash here" }],
        },
        true,
      ),
    ).toBe("Moved a.md into /w/d; a.md stays where it was too: no trash here");
  });

  it("passes on why the machine refused", () => {
    expect(transferNotice({ op: "refused", reason: "a cannot go inside itself" }, false)).toBe(
      "a cannot go inside itself",
    );
  });
});

describe("leftToMove", () => {
  it("keeps what was cut and did not move, to be pasted elsewhere", () => {
    const clip = { machine: "m", paths: ["/w/a.md", "/w/b", "/w/pipe"], moving: true };
    expect(
      leftToMove(clip, {
        op: "transferred",
        paths: ["/w/d/b"],
        skipped: ["/w/a.md"],
        failed: [{ path: "/w/pipe", reason: "busy" }],
      }),
    ).toEqual({ machine: "m", paths: ["/w/a.md", "/w/pipe"], moving: true });
    expect(leftToMove(clip, { op: "transferred", paths: [], skipped: [] })).toBeUndefined();
    expect(leftToMove(clip, { op: "refused", reason: "no" })).toEqual(clip);
  });
});

describe("trashNotice", () => {
  it("names one thrown away and counts more", () => {
    expect(trashNotice({ op: "trashed", paths: ["/w/a.md"] })).toBe("Moved a.md to the trash");
    expect(trashNotice({ op: "trashed", paths: ["/w/a.md", "/w/b"] })).toBe("Moved 2 to the trash");
    expect(trashNotice({ op: "refused", reason: "no trash here" })).toBe("no trash here");
    expect(
      trashNotice({
        op: "trashed",
        paths: ["/w/a.md"],
        failed: [{ path: "/w/b", reason: "gone" }],
      }),
    ).toBe("Moved a.md to the trash; b: gone");
    expect(
      trashNotice({ op: "trashed", paths: [], failed: [{ path: "/w/b", reason: "gone" }] }),
    ).toBe("b: gone");
  });
});
