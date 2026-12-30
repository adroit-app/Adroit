import { describe, expect, it } from "vitest";
import type { Message, Party } from "./correspondence.ts";
import { exchanges, Followed, grantFor, mayAsk } from "./exchanges.ts";
import type { Decision, Proposal } from "./relays.ts";
import type { Policy } from "./requests.ts";

const party = (code: string, name: string | null = `${code}'s work`): Party => ({
  code,
  session: `session-${code}`,
  name,
  cwd: "/w",
});
const me = party("me");
const ann = party("ann");
const bob = party("bob");
const message = (
  sequence: number,
  sender: Party,
  recipient: Party,
  over: Partial<Message> = {},
): Message => ({
  sequence,
  id: `m${sequence}`,
  sender,
  recipient,
  body: `body ${sequence}`,
  at: sequence * 1000,
  delivery: { state: "accepted", host: "h", at: sequence * 1000, native_message: null },
  ...over,
});
const proposal = (
  sequence: number,
  proposer: Party,
  recipients: Party[],
  decision: Decision = { state: "pending" },
): Proposal => ({
  sequence,
  id: `p${sequence}`,
  proposer,
  recipients,
  body: `words ${sequence}`,
  at: sequence * 1000,
  decision,
});
const said = (messages: Message[], proposals: Proposal[] = []) =>
  exchanges((one) => one.code === "me", messages, proposals);

describe("what a session said with others", () => {
  it("is told by the other session, the last spoken with first, each in the order said", () => {
    const told = said([
      message(1, me, ann),
      message(2, bob, me),
      message(3, ann, me),
      message(4, me, ann),
    ]);
    expect(told.map((one) => [one.peer.code, one.said.map((each) => each.body)])).toEqual([
      ["ann", ["body 1", "body 3", "body 4"]],
      ["bob", ["body 2"]],
    ]);
    expect(told[0]?.said.map((one) => one.ours)).toEqual([true, false, true]);
  });
  it("leaves out what the session was told of itself", () => {
    expect(said([message(1, me, me, { kind: "notice" })])).toEqual([]);
  });
  it("names the other session as it was named last", () => {
    const [only] = said([message(1, me, ann), message(2, party("ann", "Renamed"), me)]);
    expect(only?.peer.name).toBe("Renamed");
  });
  it("tells plain words, work asked for and the user's own words apart", () => {
    const [only] = said([
      message(1, me, ann),
      message(2, me, ann, { kind: "request", handling: "work" }),
      message(3, ann, me, { kind: "request", handling: "information" }),
      message(4, me, ann, { kind: "relayed", relay: { proposal: "p", approved_at: 1 } }),
    ]);
    expect(only?.said.map((one) => one.as)).toEqual(["message", "work", "information", "yours"]);
  });
  it("tells what did not arrive, and why", () => {
    const [only] = said([
      message(1, me, ann, { delivery: { state: "failed", host: "h", at: 1, reason: "stopped" } }),
      message(2, me, ann, { delivery: { state: "uncertain", host: "h", at: 1 } }),
      message(3, me, ann, { delivery: { state: "sending", host: "h", at: 1 } }),
      message(4, me, ann, { delivery: { state: "pending" } }),
    ]);
    expect(only?.said.map((one) => [one.state, one.reason])).toEqual([
      ["failed", "stopped"],
      ["uncertain", null],
      ["waiting", null],
      ["waiting", null],
    ]);
  });
});

it("tells apart a parent's words, asked for or not, and what the machine told a parent", () => {
  const told = said(
    [
      message(1, ann, me, { kind: "message", handling: "parent" }),
      message(2, ann, me, { kind: "request", handling: "parent" }),
      message(3, me, ann, { kind: "notice", handling: "notice" }),
    ],
    [],
  );
  expect(told[0]?.said.map((one) => one.as)).toEqual(["parent", "parent", "notice"]);
});

describe("words a session wants to pass on as the user's", () => {
  it("wait on the user with each session they are for, and are counted", () => {
    const told = said([message(1, me, ann)], [proposal(2, me, [ann, bob]), proposal(3, ann, [me])]);
    expect(told.map((one) => [one.peer.code, one.waiting])).toEqual([
      ["ann", 2],
      ["bob", 1],
    ]);
    expect(told[0]?.said.map((one) => [one.body, one.state, one.ours])).toEqual([
      ["body 1", "sent", true],
      ["words 2", "proposed", true],
      ["words 3", "proposed", false],
    ]);
    expect(told[0]?.said[1]?.proposal?.id).toBe("p2");
  });
  it("are told once when they went, as the message they became", () => {
    const approved: Decision = {
      state: "approved",
      at: 1,
      selected: ["ann"],
      sent: ["m2"],
      missed: [],
    };
    const told = said(
      [message(2, me, ann, { kind: "relayed", relay: { proposal: "p1", approved_at: 1 } })],
      [proposal(1, me, [ann, bob], approved)],
    );
    expect(told.map((one) => one.said.length)).toEqual([1]);
  });
  it("are told as not passed on when declined, or when the session could not take them", () => {
    const missed: Decision = {
      state: "approved",
      at: 1,
      selected: ["ann", "bob"],
      sent: ["m"],
      missed: [bob],
    };
    const told = said(
      [],
      [proposal(1, me, [ann], { state: "declined", at: 1 }), proposal(2, me, [ann, bob], missed)],
    );
    expect(told.map((one) => [one.peer.code, one.said.map((each) => each.state)])).toEqual([
      ["bob", ["missed"]],
      ["ann", ["declined"]],
    ]);
  });
});

describe("accepting work", () => {
  const policy: Policy = {
    settings: { enabled: true, requests: true },
    opened_by: ann,
    requesters: [{ sender: bob, allowed: true, choice: true }],
  };
  it("is as the user chose, else only from the session that opened this one", () => {
    expect([mayAsk(policy, "ann"), mayAsk(policy, "bob"), mayAsk(policy, "eve")]).toEqual([
      true,
      true,
      false,
    ]);
  });
  it("is from the parent too, unless the user refused it", () => {
    const parented = { ...policy, opened_by: null, parent: ann };
    expect(mayAsk(parented, "ann")).toBe(true);
    expect([grantFor(parented, "ann", true), grantFor(parented, "ann", false)]).toEqual([
      null,
      false,
    ]);
    const refused = { ...parented, requesters: [{ sender: ann, allowed: false, choice: false }] };
    expect(mayAsk(refused, "ann")).toBe(false);
  });
  it("keeps no choice where the user goes back to what holds without one", () => {
    expect([grantFor(policy, "ann", true), grantFor(policy, "ann", false)]).toEqual([null, false]);
    expect([grantFor(policy, "bob", true), grantFor(policy, "bob", false)]).toEqual([true, null]);
  });
});

describe("following records kept in order", () => {
  const all = [1, 2, 3, 4, 5].map((sequence) => ({ sequence, settled: sequence !== 4 }));
  const reads: number[] = [];
  const read = async (after: number) => {
    reads.push(after);
    const rest = all.filter((one) => one.sequence > after);
    const records = rest.slice(0, 2).map((one) => ({ ...one }));
    return { records, next: rest.length > 2 ? (records.at(-1)?.sequence ?? null) : null };
  };
  it("reads every page once, then only from the first that may still change", async () => {
    const followed = new Followed<{ sequence: number; settled: boolean }>(
      read,
      (one) => one.settled,
    );
    expect((await followed.read()).map((one) => one.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(reads.splice(0)).toEqual([0, 2, 4]);
    const fourth = all[3];
    if (fourth) fourth.settled = true;
    expect((await followed.read()).map((one) => one.settled)).toEqual(all.map(() => true));
    expect(reads.splice(0)).toEqual([3]);
    all.push({ sequence: 6, settled: true });
    expect(await followed.read()).toHaveLength(6);
    expect(reads.splice(0)).toEqual([5]);
  });
});
