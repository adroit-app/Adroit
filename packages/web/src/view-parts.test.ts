import { describe, expect, it } from "vitest";
import { badgeColor, diffLineKind, viewIcon } from "./view-parts.ts";

describe("diffLineKind", () => {
  it("tells hunks, added, removed and context lines apart", () => {
    expect(diffLineKind("@@ -1,2 +1,2 @@")).toBe("hunk");
    expect(diffLineKind("+b")).toBe("added");
    expect(diffLineKind("-a")).toBe("removed");
    expect(diffLineKind(" kept")).toBe("context");
    expect(diffLineKind("")).toBe("context");
  });

  it("takes a file's header for neither added nor removed", () => {
    expect(diffLineKind("--- a/src/a.rs")).toBe("file");
    expect(diffLineKind("+++ b/src/a.rs")).toBe("file");
    expect(diffLineKind("diff --git a/x b/x")).toBe("file");
  });
});

describe("badgeColor", () => {
  it("is a colour written #rrggbb, and nothing else", () => {
    expect(badgeColor("#d73a4a")).toBe("#d73a4a");
    expect(badgeColor("#D73A4A")).toBe("#D73A4A");
    expect(badgeColor("d73a4a")).toBeUndefined();
    expect(badgeColor("red")).toBeUndefined();
    expect(badgeColor("#fff); background: url(x)")).toBeUndefined();
    expect(badgeColor(undefined)).toBeUndefined();
  });
});

describe("viewIcon", () => {
  it("draws each name the spec gives, and leaves out one it does not know", () => {
    for (const name of [
      "pull-request",
      "pull-request-draft",
      "merged",
      "issue",
      "issue-closed",
      "check",
      "x",
      "running",
      "skipped",
      "comment",
      "file",
      "branch",
      "commit",
      "warning",
    ])
      expect(viewIcon(name), name).toBeDefined();
    expect(viewIcon("rocket")).toBeUndefined();
    expect(viewIcon("toString")).toBeUndefined();
  });
});
