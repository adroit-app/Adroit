import { describe, expect, it } from "vitest";
import { keptOwnThemes, themeOptions } from "./settings-appearance.ts";
import { DEFAULT_THEMES, ownThemes, THEMES } from "./themes.ts";

describe("themeOptions", () => {
  it("offers the themes of one kind, Adroit's own among them, by name", () => {
    const light = themeOptions("light");

    expect(light).toContainEqual([DEFAULT_THEMES.light, DEFAULT_THEMES.light]);
    expect(light.map(([name]) => name)).not.toContain(DEFAULT_THEMES.dark);
    expect(light).toHaveLength(THEMES.filter((theme) => theme.kind === "light").length);
  });
});

const MINE = `${Array.from({ length: 16 }, (_, at) => `palette = ${at}=#10${String(at).padStart(2, "0")}20`).join("\n")}
background = #0a0a0a
foreground = #eeeeee
`;

describe("ownThemes", () => {
  it("reads each theme the folder holds, and passes over what is not one or takes a name of Adroit's", () => {
    const { themes, wrong } = ownThemes([
      { name: "Mine", text: MINE },
      { name: "Broken", text: "background = #000000\n" },
      { name: DEFAULT_THEMES.dark, text: MINE },
    ]);

    expect(themes.map((theme) => [theme.name, theme.kind])).toEqual([["Mine", "dark"]]);
    expect(wrong).toEqual(["Broken", DEFAULT_THEMES.dark]);
  });
});

describe("themeOptions with themes of one's own", () => {
  it("offers them after Adroit's of their kind", () => {
    const { themes } = ownThemes([{ name: "Mine", text: MINE }]);

    expect(themeOptions("dark", themes).at(-1)).toEqual(["Mine", "Mine"]);
    expect(themeOptions("light", themes).map(([name]) => name)).not.toContain("Mine");
  });
});

describe("keptOwnThemes", () => {
  it("keeps what the folder holds now, and a chosen theme the folder no longer holds", () => {
    const kept = [
      { name: "Gone", text: "old" },
      { name: "Chosen", text: "kept" },
    ];
    const read = [{ name: "New", text: "new" }];

    expect(keptOwnThemes(kept, read, ["Chosen", DEFAULT_THEMES.light])).toEqual([
      { name: "New", text: "new" },
      { name: "Chosen", text: "kept" },
    ]);
  });
});
