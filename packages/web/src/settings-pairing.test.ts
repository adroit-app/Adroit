import { describe, expect, it } from "vitest";
import { pairingProblem } from "./settings-pairing.ts";

describe("pairingProblem", () => {
  it("says a machine's refusal in its own words", () => {
    expect(pairingProblem({ op: "refused", reason: "the codes did not match" }, "studio")).toBe(
      "the codes did not match",
    );
  });

  it("asks an authenticated window to reconnect when the stream fails", () => {
    expect(pairingProblem(new Error("stream reset"), "studio")).toBe(
      "Could not read pairing on studio. Reconnect to the machine and try again.",
    );
  });
});
