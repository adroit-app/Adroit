import { describe, expect, it } from "vitest";
import { worktreeBase } from "./worktree-base.ts";

const offered = { kind: "reference", remote: "origin", reference: "refs/pull/12/head" } as const;

describe("worktreeBase", () => {
  it("preserves an extension's offered base until the user replaces it", () => {
    expect(worktreeBase("offered", "", offered)).toEqual(offered);
    expect(worktreeBase("current", "", offered)).toBeUndefined();
    expect(worktreeBase("revision", " topic ", offered)).toEqual({
      kind: "revision",
      revision: "topic",
    });
  });

  it("leaves native revision syntax for the version-control provider", () => {
    expect(worktreeBase("revision", " ancestors(@, 2) ~ @ ")).toEqual({
      kind: "revision",
      revision: "ancestors(@, 2) ~ @",
    });
  });

  it("refuses an empty revision and a withdrawn offer instead of starting at the current work", () => {
    expect(() => worktreeBase("revision", "  ")).toThrow("Enter a base revision");
    expect(() => worktreeBase("offered", "")).toThrow("no longer available");
  });
});
