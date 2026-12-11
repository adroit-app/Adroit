import { describe, expect, it } from "vitest";
import { themeOptions } from "./settings-appearance.ts";
import { DEFAULT_THEMES, THEMES } from "./themes.ts";

describe("themeOptions", () => {
  it("offers the themes of one kind, Adroit's own among them, by name", () => {
    const light = themeOptions("light");

    expect(light).toContainEqual([DEFAULT_THEMES.light, DEFAULT_THEMES.light]);
    expect(light.map(([name]) => name)).not.toContain(DEFAULT_THEMES.dark);
    expect(light).toHaveLength(THEMES.filter((theme) => theme.kind === "light").length);
  });
});
