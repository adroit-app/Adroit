import { expect, it } from "vitest";
import { forgetAsked, forgetSession } from "./forget.ts";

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
