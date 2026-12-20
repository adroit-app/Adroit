import { describe, expect, it } from "vitest";
import { versionLines } from "./settings-pages.ts";

describe("versionLines", () => {
  it("tells the app's version and the server's apart", () => {
    expect(versionLines("studio", "0.2.0", "0.1.0")).toEqual([
      "adroit-next 0.2.0",
      "Server 0.1.0 on studio",
    ]);
  });

  it("tells the app's version of a machine that does not answer", () => {
    expect(versionLines("studio", "0.2.0", undefined)).toEqual(["adroit-next 0.2.0"]);
  });

  it("tells the server's version in a browser, which has no version of its own", () => {
    expect(versionLines("studio", undefined, "0.1.0")).toEqual(["adroit-next 0.1.0 on studio"]);
    expect(versionLines("studio", undefined, undefined)).toEqual(["adroit-next"]);
  });
});
