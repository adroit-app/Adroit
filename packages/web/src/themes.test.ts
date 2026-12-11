import { describe, expect, it } from "vitest";
import { DEFAULT_THEMES, namedTheme, pageColours, parseTheme, THEMES } from "./themes.ts";

const NIGHTFOX = `palette = 0=#393b44
palette = 1=#c94f6d
palette = 2=#81b29a
palette = 3=#dbc074
palette = 4=#719cd6
palette = 5=#9d79d6
palette = 6=#63cdcf
palette = 7=#dfdfe0
palette = 8=#575860
palette = 9=#d16983
palette = 10=#8ebaa4
palette = 11=#e0c989
palette = 12=#86abdc
palette = 13=#baa1e2
palette = 14=#7ad5d6
palette = 15=#e4e4e5
background = #192330
foreground = #cdcecf
cursor-color = #cdcecf
`;

describe("parseTheme", () => {
  it("reads Ghostty's theme format, its kind by which of ground and text is darker", () => {
    const theme = parseTheme("Nightfox", NIGHTFOX);
    expect(theme?.palette).toHaveLength(16);
    expect(theme?.palette[4]).toBe("#719cd6");
    expect(theme?.background).toBe("#192330");
    expect(theme?.foreground).toBe("#cdcecf");
    expect(theme?.kind).toBe("dark");
    const light = parseTheme(
      "Paper",
      NIGHTFOX.replace("background = #192330", "background = #fafafa").replace(
        "foreground = #cdcecf",
        "foreground = #202020",
      ),
    );
    expect(light?.kind).toBe("light");
  });

  it("refuses a theme missing a colour", () => {
    expect(parseTheme("Broken", NIGHTFOX.replace("palette = 9=#d16983\n", ""))).toBeUndefined();
    expect(parseTheme("Broken", NIGHTFOX.replace("background = #192330\n", ""))).toBeUndefined();
  });
});

describe("THEMES", () => {
  it("offers Adroit's themes of both kinds, the defaults among them", () => {
    const names = THEMES.map((theme) => theme.name);
    expect(names).toContain("Nightfox");
    expect(names).toContain("Dawnfox");
    expect(names).not.toContain("README.md");
    expect(THEMES.some((theme) => theme.kind === "light")).toBe(true);
    expect(namedTheme(DEFAULT_THEMES.dark)?.kind).toBe("dark");
    expect(namedTheme(DEFAULT_THEMES.light)?.kind).toBe("light");
  });
});

describe("pageColours", () => {
  it("takes the page's ground, text and state colours from the theme", () => {
    const theme = parseTheme("Nightfox", NIGHTFOX);
    if (theme === undefined) throw new Error("Nightfox is not read");
    const colours = pageColours(theme);
    expect(colours["--panel"]).toBe("#192330");
    expect(colours["--text"]).toBe("#cdcecf");
    expect(colours["--fail"]).toBe("#c94f6d");
    expect(colours["--done"]).toBe("#81b29a");
    expect(colours["--wait"]).toBe("#dbc074");
    expect(colours["--run"]).toBe("#719cd6");
    expect(colours["color-scheme"]).toBe("dark");
    expect(colours["--wait-tint"]).toBe("rgba(219, 192, 116, 0.16)");
  });

  it("colours each of the machine's resources and the context from the theme's palette", () => {
    const theme = parseTheme("Nightfox", NIGHTFOX);
    if (theme === undefined) throw new Error("Nightfox is not read");
    const colours = pageColours(theme);
    expect(colours["--usage-cpu"]).toBe("#63cdcf");
    expect(colours["--usage-context"]).toBe("#63cdcf");
    expect(colours["--usage-gpu"]).toBe("#9d79d6");
    expect(colours["--usage-memory"]).toBe("#81b29a");
    expect(colours["--usage-storage"]).toBe("#d7a472");
  });
});
