import { describe, expect, it } from "vitest";
import { boundKeys } from "./keys.ts";
import { fontFamily, namedThemes, terminalFont, themeChoice } from "./theme.ts";
import { DEFAULT_THEMES } from "./themes.ts";

describe("themeChoice", () => {
  it("keeps light or dark as chosen, and follows the system otherwise", () => {
    expect(themeChoice("light")).toBe("light");
    expect(themeChoice("dark")).toBe("dark");
    expect(themeChoice(null)).toBe("system");
    expect(themeChoice("sepia")).toBe("system");
  });
});

describe("boundKeys", () => {
  it("lists every binding by where it holds, with what it does", () => {
    const bound = boundKeys();
    expect(bound).toContainEqual({
      area: "global",
      keys: "Ctrl+q h",
      action: "window.left",
      does: "Move to the pane to the left",
    });
    expect(bound).toContainEqual({
      area: "tree",
      keys: "j",
      action: "cursor.down",
      does: "Move to the next row",
    });
    expect(bound).toContainEqual({
      area: "prompt",
      keys: "Escape",
      action: "prompt.leave",
      does: "Leave the prompt",
    });
  });
});

describe("namedThemes", () => {
  it("keeps a chosen theme of each kind, and the default for one unknown or of the other kind", () => {
    expect(namedThemes(null)).toEqual(DEFAULT_THEMES);
    expect(namedThemes(JSON.stringify({ dark: "TokyoNight", light: "Dawnfox" }))).toEqual({
      dark: "TokyoNight",
      light: "Dawnfox",
    });
    expect(namedThemes(JSON.stringify({ dark: "Dawnfox", light: "Nowhere" }))).toEqual(
      DEFAULT_THEMES,
    );
    expect(namedThemes("not json")).toEqual(DEFAULT_THEMES);
  });
});

describe("terminalFont", () => {
  it("keeps a family by name and a size within bounds, Adroit's own otherwise", () => {
    expect(terminalFont(null)).toEqual({ size: 14 });
    expect(terminalFont(JSON.stringify({ family: "Iosevka Term", size: 16 }))).toEqual({
      family: "Iosevka Term",
      size: 16,
    });
    expect(terminalFont(JSON.stringify({ family: "  ", size: 99 }))).toEqual({ size: 24 });
    expect(terminalFont(JSON.stringify({ family: 'a"b', size: 4 }))).toEqual({ size: 10 });
    expect(terminalFont("not json")).toEqual({ size: 14 });
  });

  it("names the family for CSS ahead of Adroit's own, and nothing without one", () => {
    expect(fontFamily({ family: "Iosevka Term", size: 14 })).toBe(
      '"Iosevka Term", "Adroit Terminal"',
    );
    expect(fontFamily({ size: 14 })).toBeUndefined();
  });
});

describe("namedThemes with themes of one's own", () => {
  it("keeps a chosen theme of one's own of its kind", () => {
    const mine = {
      name: "Mine",
      kind: "dark" as const,
      palette: [],
      background: "",
      foreground: "",
    };

    expect(namedThemes(JSON.stringify({ dark: "Mine" }), [mine]).dark).toBe("Mine");
    expect(namedThemes(JSON.stringify({ light: "Mine" }), [mine]).light).toBe(DEFAULT_THEMES.light);
  });
});
