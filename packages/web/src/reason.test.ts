import { describe, expect, it } from "vitest";
import { reasonOf } from "./reason.ts";

describe("reasonOf", () => {
  it("says why without the error's type or the program that passed it on", () => {
    expect(
      reasonOf(
        new Error(
          "adroit-next: the agent refused session/options: could not read Claude Code options",
        ),
      ),
    ).toBe("The agent refused session/options: could not read Claude Code options");
  });

  it("takes a thrown value that is not an error as it is", () => {
    expect(reasonOf("no machine")).toBe("No machine");
  });
});
