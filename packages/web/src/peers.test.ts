import { expect, it } from "vitest";
import { namedPeer, openPeer } from "./peers.ts";
import type { Session } from "./sessions.ts";

const session = (id: string, code: string | undefined, title?: string) =>
  ({ id, code, title }) as Session;
const sessions = () => [
  session("old", "k2m4", "Fix the parser"),
  session("plain", "efgh"),
  session("new", "k2m4", "Fix the parser again"),
  session("nameless", undefined, "From before codes"),
];

it("finds a conversation's latest session by its code or by any session's id in it", () => {
  const find = namedPeer(sessions);
  const latest = { id: "new", code: "k2m4", name: "Fix the parser again" };
  expect(find("k2m4")).toEqual(latest);
  expect(find("old")).toEqual(latest);
  expect(find("efgh")).toEqual({ id: "plain", code: "efgh", name: null });
});

it("knows no peer where a session is not listed or has no code to be told by", () => {
  const find = namedPeer(sessions);
  expect(find("gone")).toBeUndefined();
  expect(find("nameless")).toBeUndefined();
});

it("opens the latest session of the conversation, though it was continued since the message", () => {
  const opened: string[] = [];
  const missed: string[] = [];
  const open = openPeer(
    sessions,
    (id) => opened.push(id),
    (peer) => missed.push(peer.code),
  );
  open({ id: "old", code: "k2m4", name: null });
  open({ id: "gone", code: "lost", name: "Removed" });
  expect(opened).toEqual(["new"]);
  expect(missed).toEqual(["lost"]);
});
