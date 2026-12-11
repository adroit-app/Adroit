import { describe, expect, it } from "vitest";
import { iconsMatching } from "./icon-picker.ts";
import { ICON_NAMES, isIconName } from "./icons.ts";

describe("iconsMatching", () => {
  it("keeps the icons whose names hold the filter, ignoring case and spaces around it", () => {
    expect(iconsMatching(["git-branch", "git-commit", "files"], "  GIT ")).toEqual([
      "git-branch",
      "git-commit",
    ]);
  });

  it("keeps every icon when the filter is empty", () => {
    expect(iconsMatching(ICON_NAMES, "")).toEqual(ICON_NAMES);
  });
});

describe("isIconName", () => {
  it("knows the icons the page has, and nothing else", () => {
    expect(ICON_NAMES.every(isIconName)).toBe(true);
    expect(isIconName("no-such-icon")).toBe(false);
    expect(isIconName("toString")).toBe(false);
  });
});
