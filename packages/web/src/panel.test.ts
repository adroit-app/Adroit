import { describe, expect, it } from "vitest";
import {
  arranged,
  OVERVIEW_PARTS,
  type PanelArrangement,
  panelArrangement,
  SESSION_TABS,
  shifted,
  toggled,
} from "./panel.ts";

const names = (list: readonly { name: string }[]) => list.map((one) => one.name);

describe("panelArrangement", () => {
  it("is Adroit's own when nothing is kept, or what is kept does not read", () => {
    for (const stored of [null, "", "{", "[]", '{"tabs":3}']) {
      const arrangement = panelArrangement(stored);
      expect(names(arrangement.tabs)).toEqual([...SESSION_TABS]);
      expect(names(arrangement.overview)).toEqual([...OVERVIEW_PARTS]);
      expect(arrangement.tabs.every((one) => one.shown)).toBe(true);
    }
  });

  it("keeps the kept order, drops names Adroit no longer has, and adds new ones at the end", () => {
    const arrangement = panelArrangement(
      JSON.stringify({
        tabs: [
          { name: "changes", shown: true },
          { name: "gone", shown: true },
          { name: "overview", shown: false },
          { name: "changes", shown: false },
        ],
        overview: [{ name: "links", shown: true }],
      }),
    );
    expect(names(arrangement.tabs)).toEqual([
      "changes",
      "overview",
      ...SESSION_TABS.filter((one) => one !== "changes" && one !== "overview"),
    ]);
    expect(arrangement.tabs[0]).toEqual({ name: "changes", shown: true });
    expect(arrangement.tabs[1]).toEqual({ name: "overview", shown: false });
    expect(names(arrangement.overview)[0]).toBe("links");
    expect(names(arrangement.overview)).toHaveLength(OVERVIEW_PARTS.length);
  });
});

describe("arranged", () => {
  const tabs = [{ name: "overview" }, { name: "files" }, { name: "changes" }];
  const arrangement = (over: Partial<PanelArrangement>): PanelArrangement => ({
    ...panelArrangement(null),
    ...over,
  });

  it("puts what is shown in the arranged order, and leaves out what is not", () => {
    const shown = arranged(
      tabs,
      arrangement({
        tabs: [
          { name: "changes", shown: true },
          { name: "files", shown: false },
          { name: "overview", shown: true },
        ],
      }).tabs,
    );
    expect(names(shown)).toEqual(["changes", "overview"]);
  });

  it("leaves out an arranged name this place does not have", () => {
    expect(names(arranged([{ name: "files" }], panelArrangement(null).tabs))).toEqual(["files"]);
  });

  it("keeps the first one when everything would be left out, so the panel is never empty", () => {
    const hidden = panelArrangement(null).tabs.map((one) => ({ ...one, shown: false }));
    expect(names(arranged(tabs, hidden))).toEqual(["overview"]);
  });
});

describe("changing the arrangement", () => {
  it("moves one up or down, and no further than the ends", () => {
    const start = panelArrangement(null);
    const up = shifted(start, "tabs", "files", -1);
    expect(names(up.tabs).slice(0, 2)).toEqual(["files", "overview"]);
    expect(shifted(up, "tabs", "files", -1)).toEqual(up);
    const last = SESSION_TABS[SESSION_TABS.length - 1] ?? "";
    expect(shifted(start, "tabs", last, 1)).toEqual(start);
    expect(names(start.tabs)[0]).toBe("overview");
  });

  it("shows or hides one", () => {
    const hidden = toggled(panelArrangement(null), "overview", "images", false);
    expect(hidden.overview.find((one) => one.name === "images")?.shown).toBe(false);
    expect(toggled(hidden, "overview", "images", true)).toEqual(panelArrangement(null));
  });
});
