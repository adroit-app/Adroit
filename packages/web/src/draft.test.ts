import { describe, expect, it } from "vitest";
import { draftPlace } from "./draft.ts";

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
