import { describe, expect, it } from "vitest";
import { draftAddress, draftPlace } from "./draft.ts";

describe("draftPlace", () => {
  it("is the folder a new session's address names", () => {
    expect(draftPlace("#/new/%2Fsrc%2Fapp")).toBe("/src/app");
  });

  it("is nothing for a new session with no folder, and for any other address", () => {
    expect(draftPlace("#/new")).toBeUndefined();
    expect(draftPlace("#/session/s1")).toBeUndefined();
    expect(draftPlace("")).toBeUndefined();
  });
});

describe("draftAddress", () => {
  it("is the folder's own address, or scratch's for none", () => {
    expect(draftAddress("/src/app", [])).toBe("#/new/%2Fsrc%2Fapp");
    expect(draftAddress("", ["#/new/%2Fsrc%2Fapp"])).toBe("#/new");
  });

  it("is one of its own, in no folder, where another draft has that address", () => {
    const beside = draftAddress("", ["#/new"]);
    expect(beside).toMatch(/^#\/new\?/);
    expect(draftPlace(beside)).toBeUndefined();
    expect(draftAddress("", ["#/new", beside])).not.toBe(beside);
  });
});
