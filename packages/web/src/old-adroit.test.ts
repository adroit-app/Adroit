import { describe, expect, it } from "vitest";
import { keyFile } from "./keys.ts";
import { oldKeys, oldLooks } from "./old-adroit.ts";

describe("oldKeys", () => {
  it("carries bindings to the actions they are named by here", () => {
    const carried = oldKeys(
      `[global]
"Ctrl+q n" = "tab.next"
"Ctrl+q s" = "window.split"
"Ctrl+q 1" = "tab.go 1"
"Ctrl+q e" = "window.edit"
[tree]
"d" = "file.trash"
"j" = "cursor.down"
[lightbox]
"q" = "lightbox.close"
`,
      "",
    );
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({
      "Ctrl+q n": "tab.next",
      "Ctrl+q s": "pane.rows",
      "Ctrl+q 1": "tab.1",
    });
    expect(file.areas.tree).toEqual({ j: "cursor.down" });
    expect(file.areas.files).toEqual({ d: "file.trash" });
    expect(carried.dropped).toEqual([
      '"Ctrl+q e" = "window.edit" in [global]',
      '"q" = "lightbox.close" in [lightbox]',
    ]);
  });

  it("leaves the bindings this browser keeps as they are", () => {
    const carried = oldKeys(
      `[global]
"Ctrl+q n" = "tab.next"
"Ctrl+q p" = "tab.prev"
`,
      `[global]
"Ctrl+q n" = "session.new"
`,
    );
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({ "Ctrl+q n": "session.new", "Ctrl+q p": "tab.prev" });
  });

  it("says what is wrong with a file that is not TOML", () => {
    expect(typeof oldKeys("[global", "")).toBe("string");
  });
});

describe("oldLooks", () => {
  it("carries the appearance, the named themes and the font", () => {
    expect(
      oldLooks(`appearance = "dark"
light_theme = "Dawnfox"
dark_theme = "Nightfox"
font_family = "Iosevka"
font_size = 13.0
zoom = 1.2
`),
    ).toEqual({
      theme: "dark",
      themes: { light: "Dawnfox", dark: "Nightfox" },
      font: { family: "Iosevka", size: 13 },
      dropped: ["zoom"],
    });
  });

  it("follows the system and keeps Adroit's own font when those were left unset", () => {
    expect(oldLooks(`appearance = "system"\nfont_family = ""\nfont_size = 13.0\n`)).toEqual({
      theme: "system",
      themes: {},
      font: { size: 13 },
      dropped: [],
    });
  });

  it("tells a theme it has not by name", () => {
    const looks = oldLooks(`light_theme = "Nowhere"\n`);
    if (typeof looks === "string") throw new Error(looks);
    expect(looks.themes).toEqual({});
    expect(looks.dropped).toEqual(["light_theme"]);
  });
});
