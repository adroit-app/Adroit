import { describe, expect, it } from "vitest";
import { startupOptions, startupValues, withStartupValue } from "./startup.ts";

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
  it("keeps the options as the agent wrote and ordered them, without kinds it does not know", () => {
    expect(startupOptions(snapshot)).toEqual(snapshot.configOptions.slice(0, 2));
    expect(
      startupOptions({ configOptions: [null, { configId: "broken", type: "select" }] }),
    ).toEqual([]);
    expect(startupOptions(null)).toEqual([]);
  });

  it("sends only changed values, in the agent's order", () => {
    const offered = startupOptions(snapshot);
    const toggled = withStartupValue(offered, "native-toggle", true);
    const picked = withStartupValue(toggled, "native-model", "small");
    expect(startupValues(offered, picked)).toEqual([
      { configId: "native-model", type: "id", value: "small" },
      { configId: "native-toggle", type: "boolean", value: true },
    ]);
    expect(startupValues(offered, withStartupValue(picked, "native-model", "large"))).toEqual([
      { configId: "native-toggle", type: "boolean", value: true },
    ]);
  });

  it("refuses a value the agent does not offer", () => {
    const offered = startupOptions(snapshot);
    expect(() => withStartupValue(offered, "native-model", "not-offered")).toThrow();
    expect(() => withStartupValue(offered, "native-toggle", "true")).toThrow();
    expect(() => withStartupValue(offered, "future", "invented")).toThrow();
  });
});
