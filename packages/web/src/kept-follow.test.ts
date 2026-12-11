import { describe, expect, it } from "vitest";
import { changed } from "./kept-follow.ts";

describe("what a change kept in another window is", () => {
  it("is the keys for the keys file and what was used of it", () => {
    expect(changed("adroit.keys")).toEqual(["keys"]);
    expect(changed("adroit.keys.used")).toEqual(["keys"]);
  });

  it("is the theme for the appearance and the named themes", () => {
    expect(changed("adroit.theme")).toEqual(["theme"]);
    expect(changed("adroit.themes")).toEqual(["theme"]);
  });

  it("is the terminals' font for the font", () => {
    expect(changed("adroit.font")).toEqual(["font"]);
  });

  it("is everything when the storage was cleared", () => {
    expect(changed(null)).toEqual(["keys", "theme", "font"]);
  });

  it("is nothing for what a window keeps of its own", () => {
    expect(changed("adroit.layout.abc")).toEqual([]);
    expect(changed("adroit.prompt.x")).toEqual([]);
  });
});
