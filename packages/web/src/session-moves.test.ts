import { describe, expect, it } from "vitest";
import { movedAway, SessionMoves } from "./session-moves.ts";

describe("a session seen to leave one environment of a machine for another", () => {
  it("moved once the environment it went to lists it after the one it left stopped", () => {
    const moves = new SessionMoves();
    moves.listed("m", ["a", "b"], ["a"], new Map([["m@work", []]]));

    const moved = moves.listed("m@work", [], ["b"], new Map([["m", ["a"]]]));

    expect(moved).toEqual([{ id: "b", from: "m", to: "m@work" }]);
  });
  it("moved once the environment it left stops listing it after the other began", () => {
    const moves = new SessionMoves();
    expect(moves.listed("m@work", [], ["b"], new Map([["m", ["a", "b"]]]))).toEqual([]);

    const moved = moves.listed("m", ["a", "b"], ["a"], new Map([["m@work", ["b"]]]));

    expect(moved).toEqual([{ id: "b", from: "m", to: "m@work" }]);
  });
  it("did not move when it was forgotten, or came back to where it was", () => {
    const moves = new SessionMoves();
    expect(moves.listed("m", ["a"], [], new Map([["m@work", []]]))).toEqual([]);
    expect(moves.listed("m", [], ["a"], new Map([["m@work", []]]))).toEqual([]);
  });
  it("did not move from another machine, whose sessions are no others of this one", () => {
    const moves = new SessionMoves();
    moves.listed("other", ["a"], [], new Map());

    expect(moves.listed("m", [], ["a"], new Map())).toEqual([]);
  });
});

describe("a shown session that moved while the page was closed", () => {
  it("follows to the environment of its machine that lists it once the one it was in does not", () => {
    const moved = movedAway(
      [{ machine: "m", id: "b" }],
      new Map([
        ["m", ["a"]],
        ["m@work", ["b"]],
      ]),
    );

    expect(moved).toEqual([{ id: "b", from: "m", to: "m@work" }]);
  });
  it("stays until both lists have come", () => {
    expect(movedAway([{ machine: "m", id: "b" }], new Map([["m@work", ["b"]]]))).toEqual([]);
    expect(movedAway([{ machine: "m", id: "b" }], new Map([["m", ["a"]]]))).toEqual([]);
  });
  it("stays where it is still listed, and on another machine's list goes nowhere", () => {
    expect(
      movedAway(
        [{ machine: "m", id: "b" }],
        new Map([
          ["m", ["b"]],
          ["m@work", ["b"]],
        ]),
      ),
    ).toEqual([]);
    expect(
      movedAway(
        [{ machine: "m", id: "b" }],
        new Map([
          ["m", []],
          ["other", ["b"]],
        ]),
      ),
    ).toEqual([]);
  });
  it("is followed once however many panes show it", () => {
    const moved = movedAway(
      [
        { machine: "m", id: "b" },
        { machine: "m", id: "b" },
      ],
      new Map([
        ["m", []],
        ["m@work", ["b"]],
      ]),
    );

    expect(moved).toEqual([{ id: "b", from: "m", to: "m@work" }]);
  });
});
