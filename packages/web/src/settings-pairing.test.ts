import { describe, expect, it } from "vitest";
import { pairingProblem } from "./settings-pairing.ts";

describe("pairingProblem", () => {
  it("says a machine's refusal in its own words", () => {
    expect(pairingProblem({ op: "refused", reason: "the codes did not match" }, "studio")).toBe(
      "the codes did not match",
    );
  });

  it("says where to pair from when the machine would not take the stream", () => {
    expect(pairingProblem(new Error("stream reset"), "studio")).toBe(
      "Only studio's own user pairs devices with it: open these settings in the app on studio, or run adroit-next pair there.",
    );
  });
});
