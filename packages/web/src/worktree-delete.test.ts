import { describe, expect, it } from "vitest";
import { deleteWorktreeAsked } from "./worktree-delete.ts";

const LOST =
  "The worktree's folder is deleted, with every file in it that is not committed. Its branch and commits stay.";

describe("deleting a worktree", () => {
  it("says what goes and what stays", () => {
    const asked = deleteWorktreeAsked("gift-cards", { sessions: [], terminals: [], editors: [] });
    expect(asked).toEqual({ title: "Delete gift-cards", body: LOST, go: "Delete", risk: "danger" });
  });

  it("says first what it closes", () => {
    const closes = { sessions: ["a"], terminals: ["b", "c"], editors: [] };
    expect(deleteWorktreeAsked("gift-cards", closes).body).toBe(
      `This closes 1 session and 2 terminals first. ${LOST}`,
    );
  });
});
