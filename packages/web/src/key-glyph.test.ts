import { describe, expect, it } from "vitest";
import { keyGlyphs } from "./key-glyph.ts";

describe("how a key is shown", () => {
  it("shows the arrow keys as arrows, alone or held", () => {
    expect(keyGlyphs("ArrowDown")).toBe("↓");
    expect(keyGlyphs("ArrowUp")).toBe("↑");
    expect(keyGlyphs("Ctrl+ArrowLeft")).toBe("Ctrl+←");
    expect(keyGlyphs("ArrowRight")).toBe("→");
  });

  it("leaves the other keys as they are named", () => {
    expect(keyGlyphs("Ctrl+q")).toBe("Ctrl+q");
    expect(keyGlyphs("Enter")).toBe("Enter");
  });
});
