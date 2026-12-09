import { describe, expect, it } from "vitest";
import { startupControls, startupValues } from "./startup.ts";

const snapshot = {
  configOptions: [
    {
      configId: "native-model",
      name: "Engine",
      type: "select",
      currentValue: "large",
      options: [
        {
          name: "Native",
          options: [
            { value: "large", name: "Large" },
            { value: "small", name: "Small" },
          ],
        },
      ],
    },
    { configId: "native-toggle", name: "Fast", type: "boolean", currentValue: false },
    { configId: "future", name: "Future", type: "_native", currentValue: { keep: true } },
  ],
};

describe("startup choices", () => {
  it("uses the agent's order, names and grouped choices without requiring categories", () => {
    expect(startupControls(snapshot)).toEqual([
      {
        id: "native-model",
        name: "Engine",
        value: "large",
        choices: [
          { value: "large", name: "Large", group: "Native" },
          { value: "small", name: "Small", group: "Native" },
        ],
      },
      { id: "native-toggle", name: "Fast", value: false },
    ]);
    expect(startupControls(null)).toEqual([]);
  });

  it("sends only changed, supported values in the agent's order", () => {
    const changes = new Map<string, string | boolean>([
      ["native-toggle", true],
      ["native-model", "small"],
      ["future", "invented"],
    ]);
    expect(startupValues(startupControls(snapshot), changes)).toEqual([
      { configId: "native-model", type: "id", value: "small" },
      { configId: "native-toggle", type: "boolean", value: true },
    ]);
    expect(startupValues(startupControls(snapshot), new Map([["native-model", "large"]]))).toEqual(
      [],
    );
    expect(
      startupValues(startupControls(snapshot), new Map([["native-model", "not-offered"]])),
    ).toEqual([]);
  });
});
