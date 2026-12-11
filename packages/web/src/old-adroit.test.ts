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

  it("leaves a kept binding written another way, or held everywhere, as it is", () => {
    const carried = oldKeys(
      `[global]
"Ctrl+q Ctrl+n" = "tab.next"
[tree]
"Ctrl+q p" = "session.stop"
`,
      `[global]
"Ctrl+q n" = "session.new"
"Ctrl+q p" = "picker.open"
`,
    );
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({ "Ctrl+q n": "session.new", "Ctrl+q p": "picker.open" });
    expect(file.areas.tree).toBeUndefined();
  });

  it("carries what the old tree did with its files to the files here", () => {
    const carried = oldKeys(
      `[tree]
"z" = "directory.new"
"D" = "none"
`,
      "",
    );
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.areas.files).toEqual({ z: "directory.new", D: "none" });
    expect(file.areas.tree).toEqual({ D: "none" });
  });

  it("reads the keys as the old Adroit wrote them", () => {
    const carried = oldKeys(
      `[global]
"Ctrl+q Plus" = "window.shorter"
"Ctrl+q Shift+j" = "window.next"
"Cmd+}" = "tab.next"
`,
      "",
      true,
    );
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({
      "Ctrl+q +": "window.shorter",
      "Ctrl+q J": "window.next",
      "Mod+}": "tab.next",
    });
  });

  it("keeps an area's binding over the global one of the same old file", () => {
    const carried = oldKeys(`[global]\nF2 = "shell.open"\n[tree]\nF2 = "session.stop"\n`, "");
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({ F2: "shell.open" });
    expect(file.areas.tree).toEqual({ F2: "session.stop" });
  });

  it("carries nothing over a kept keys.toml with a mistake", () => {
    expect(oldKeys(`[global]\nF2 = "session.stop"\n`, "[global")).toMatch(/mistake/);
  });

  it("carries to the details only what the details do here", () => {
    const carried = oldKeys(`[details]\nj = "cursor.down"\n"1" = "details.tab 1"\n`, "");
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.areas.details).toEqual({ "1": "details.tab 1" });
    expect(carried.dropped).toEqual(['"j" = "cursor.down" in [details]']);
  });

  it("reads Ctrl with Shift off macOS as Mod, as a key pressed here is read", () => {
    const carried = oldKeys(`[global]\n"Ctrl+Shift+j" = "tab.next"\n`, "", false);
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.global).toEqual({ "Mod+j": "tab.next" });
  });

  it("tells the bindings of an agent's console it cannot carry", () => {
    const carried = oldKeys(`[console.codex]\nF2 = "prompt.write"\n`, "");
    if (typeof carried === "string") throw new Error(carried);
    expect(carried.dropped).toEqual(['"F2" = "prompt.write" in [console.codex]']);
  });

  it("carries to the details what they do here besides moving the old cursor", () => {
    const carried = oldKeys(`[details]\nF2 = "keys.help"\n`, "");
    if (typeof carried === "string") throw new Error(carried);
    const file = keyFile(carried.keys);
    if (typeof file === "string") throw new Error(file);
    expect(file.areas.details).toEqual({ F2: "keys.help" });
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
