import { expect, it } from "vitest";
import { forgetAsked, forgetClosedAsked, forgetSession, forgetSessions } from "./forget.ts";

it("asks before a stopped session is forgotten, saying its agent keeps the conversation", () => {
  expect(forgetAsked("Fix the bug")).toEqual({
    title: "Forget Fix the bug",
    body: "It leaves the tree and its log is deleted. Its agent keeps the conversation, for a new session to resume.",
    go: "Forget",
    risk: "danger",
  });
});

it("takes a session as forgotten only once its machine says so", async () => {
  await expect(forgetSession(async () => ({ op: "forgotten", id: "s1" }), "s1")).resolves.toEqual({
    forgotten: ["s1"],
  });
  await expect(
    forgetSession(async () => ({ op: "forgotten", id: "s1", earlier: ["s0"] }), "s1"),
  ).resolves.toEqual({ forgotten: ["s1", "s0"] });
  await expect(
    forgetSession(async () => ({ op: "refused", reason: "it still runs; end it first" }), "s1"),
  ).resolves.toEqual({ refused: "it still runs; end it first" });
  await expect(
    forgetSession(async () => {
      throw new Error("the link ended");
    }, "s1"),
  ).resolves.toEqual({ refused: "the link ended" });
});

it("asks before the closed sessions of a folder are forgotten, saying how many", () => {
  expect(forgetClosedAsked("bookshop", 3)).toEqual({
    title: "Forget closed sessions in bookshop",
    body: "3 sessions leave the tree and their logs are deleted. Their agents keep the conversations, for new sessions to resume.",
    go: "Forget",
    risk: "danger",
  });
  expect(forgetClosedAsked("bookshop", 1).body).toBe(
    "1 session leaves the tree and its log is deleted. Its agent keeps the conversation, for a new session to resume.",
  );
});

it("forgets each of several sessions, going on past one that is refused", async () => {
  const answer = await forgetSessions(
    async ({ id }) =>
      id === "b"
        ? { op: "refused", reason: "it still runs; end it first" }
        : { op: "forgotten", id, ...(id === "c" ? { earlier: ["c0"] } : {}) },
    ["a", "b", "c"],
  );
  expect(answer).toEqual({
    forgotten: ["a", "c", "c0"],
    refused: ["it still runs; end it first"],
  });
});
