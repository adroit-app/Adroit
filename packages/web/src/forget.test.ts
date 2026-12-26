import { expect, it, vi } from "vitest";
import {
  type AskSessions,
  deleteArchivedAsked,
  deleteSessionAsked,
  deleteSessions,
} from "./forget.ts";

it("asks before a closed session is deleted, saying its agent keeps the conversation", () => {
  expect(deleteSessionAsked("Fix the bug")).toEqual({
    title: "Delete Fix the bug",
    body: "Its log is deleted, and it can no longer be read or continued here. Its agent keeps the conversation, for a new session to resume.",
    go: "Delete",
    risk: "danger",
  });
});

it("asks before many are deleted, saying which and how many", () => {
  const asked = deleteArchivedAsked("Last week and older", 3);
  expect(asked.title).toBe("Delete Last week and older");
  expect(asked.body).toMatch(/^3 sessions' logs are deleted/);
  expect(deleteArchivedAsked("Today", 1).body).toMatch(/^1 session's log is deleted/);
});

it("deletes many at once, with those that went with them", async () => {
  const ask = vi.fn<AskSessions>(async ({ id, more = [] }) => ({
    op: "forgotten",
    id,
    earlier: [...more, "c0"],
  }));
  await expect(deleteSessions(ask, ["a", "b", "c"])).resolves.toEqual({
    deleted: ["a", "b", "c", "c0"],
    refused: [],
  });
  expect(ask).toHaveBeenCalledTimes(1);
});

it("says why one is not deleted, and deletes the rest", async () => {
  const running = "it still runs; end it first";
  const ask: AskSessions = async ({ id, more = [] }) =>
    id === "b"
      ? { op: "refused", reason: running }
      : { op: "forgotten", id, earlier: more.filter((one) => one !== "b") };
  await expect(deleteSessions(ask, ["a", "b", "c"])).resolves.toEqual({
    deleted: ["a", "c"],
    refused: [running],
  });
  await expect(deleteSessions(ask, ["b", "a", "c"])).resolves.toEqual({
    deleted: ["a", "c"],
    refused: [running],
  });
});

it("deletes each by itself on a machine that takes one at a time", async () => {
  await expect(
    deleteSessions(async ({ id }) => ({ op: "forgotten", id }), ["a", "b", "c"]),
  ).resolves.toEqual({ deleted: ["a", "b", "c"], refused: [] });
});

it("deletes every one of a long archive", async () => {
  const ids = Array.from({ length: 1234 }, (_, at) => `s${at}`);
  const { deleted, refused } = await deleteSessions(
    async ({ id, more = [] }) => ({ op: "forgotten", id, earlier: more }),
    ids,
  );
  expect([...deleted].sort()).toEqual([...ids].sort());
  expect(refused).toEqual([]);
});

it("stops where the link ends, having deleted what it had", async () => {
  let asked = 0;
  const answer = await deleteSessions(
    async ({ id }) => {
      if (asked++ > 0) throw new Error("the link ended");
      return { op: "forgotten", id };
    },
    ["a", "b", "c"],
  );
  expect(answer).toEqual({ deleted: ["a"], refused: ["the link ended"] });
});
