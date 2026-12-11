import { describe, expect, it } from "vitest";
import { cellWidth, segments } from "./editor-frame.ts";

describe("a line an editor draws", () => {
  it("counts a wide character two cells", () => {
    expect(cellWidth("a")).toBe(1);
    expect(cellWidth("日")).toBe(2);
    expect(cellWidth("ア")).toBe(2);
    expect(cellWidth("ｱ")).toBe(1);
    expect(cellWidth("Ａ")).toBe(2);
  });

  it("is drawn in the styles of its runs, counted in cells", () => {
    const bold = { bold: true };
    expect(segments({ text: "Fix 日本語 now", runs: [{ from: 4, to: 10, style: bold }] })).toEqual([
      { text: "Fix " },
      { text: "日本語", style: bold },
      { text: " now" },
    ]);
  });

  it("marks the character the cursor is on", () => {
    expect(segments({ text: "日本x" }, 2)).toEqual([
      { text: "日" },
      { text: "本", cursor: true },
      { text: "x" },
    ]);
  });

  it("puts the cursor after the text on a cell of its own", () => {
    expect(segments({ text: "ab" }, 2)).toEqual([{ text: "ab" }, { text: " ", cursor: true }]);
    expect(segments({ text: "" }, 0)).toEqual([{ text: " ", cursor: true }]);
  });

  it("keeps the style of the run the cursor is in", () => {
    const red = { fg: "#ff0000" };
    expect(segments({ text: "ab", runs: [{ from: 0, to: 2, style: red }] }, 1)).toEqual([
      { text: "a", style: red },
      { text: "b", style: red, cursor: true },
    ]);
  });
});
