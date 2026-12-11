import { describe, expect, it } from "vitest";
import { badgeColor, diffLineKind, viewIcon, webLink } from "./view-parts.ts";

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

describe("webLink", () => {
  it("is an http or https address, and nothing else", () => {
    expect(webLink("https://ci/1")).toBe("https://ci/1");
    expect(webLink("http://ci/1")).toBe("http://ci/1");
    expect(webLink("javascript:alert(1)")).toBeUndefined();
    expect(webLink("data:text/html,x")).toBeUndefined();
    expect(webLink("/relative")).toBeUndefined();
    expect(webLink(undefined)).toBeUndefined();
  });
});

describe("viewIcon", () => {
  it("draws the machine's resources by Adroit's icons for them", () => {
    expect(viewIcon("processor")).toBe("cpu");
    expect(viewIcon("graphics")).toBe("gpu");
    expect(viewIcon("memory")).toBe("memory");
    expect(viewIcon("storage")).toBe("database");
  });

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
      "processor",
      "graphics",
      "memory",
      "storage",
      "usage",
      "refresh",
    ])
      expect(viewIcon(name), name).toBeDefined();
    expect(viewIcon("rocket")).toBeUndefined();
    expect(viewIcon("toString")).toBeUndefined();
  });
});
