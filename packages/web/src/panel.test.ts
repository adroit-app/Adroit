import { describe, expect, it } from "vitest";
import {
  COMPONENTS,
  defaultLayout,
  PANEL_COMPONENTS,
  type PanelLayout,
  panelLayout,
  panelText,
  place,
  shownLayout,
  tabAfter,
} from "./panel.ts";

const titles = (layout: PanelLayout) => layout.tabs.map((tab) => tab.title);
const names = (list: readonly { component: string }[]) => list.map((one) => one.component);

describe("defaultLayout", () => {
  it("places Usage and Machine in the configurable foot", () => {
    expect(defaultLayout().foot.map((one) => one.component)).toEqual(["usage", "machine"]);
  });
  it("gives the overview its parts and every other view a tab of its own", () => {
    const layout = defaultLayout();
    expect(titles(layout)).toEqual([
      "Overview",
      "Files",
      "Changes",
      "Requests",
      "Relays",
      "Timeline",
      "Correspondence",
      "Extensions",
    ]);
    expect(names(layout.tabs[0]?.components ?? [])).toEqual([
      "facts",
      "processes",
      "subagents",
      "background",
      "prompts",
      "links",
      "images",
    ]);
    expect(layout.tabs.every((tab) => tab.icon !== null)).toBe(true);
    expect(layout.foot).toEqual([place("usage"), place("machine")]);
  });

  it("places every component Adroit has exactly once", () => {
    const layout = defaultLayout();
    const all = [...layout.tabs.flatMap((tab) => names(tab.components)), ...names(layout.foot)];
    expect([...all].sort()).toEqual([...PANEL_COMPONENTS].sort());
  });

  it("describes each component with a title, an icon and what it shows", () => {
    for (const name of PANEL_COMPONENTS) {
      expect(COMPONENTS[name].title).not.toBe("");
      expect(COMPONENTS[name].about).not.toBe("");
    }
  });
});

describe("panelLayout", () => {
  it("moves previously fixed meters into an older layout's foot without changing its tabs", () => {
    const old = { tabs: [{ title: "Mine", icon: null, components: [place("facts")] }], foot: [] };
    const read = panelLayout(JSON.stringify(old));
    expect(read.tabs).toEqual(old.tabs.map((tab) => ({ id: 0, ...tab })));
    expect(read.foot.map((one) => one.component)).toEqual(["usage", "machine"]);
    expect(panelLayout(panelText({ ...read, foot: [] })).foot).toEqual([]);
  });

  it("is Adroit's own when nothing is kept, or what is kept does not read", () => {
    for (const stored of [null, "", "{", "[]", '{"tabs":3}', '{"tabs":[]}', '{"tabs":[{"x":1}]}']) {
      expect(panelLayout(stored)).toEqual(defaultLayout());
    }
  });

  it("reads back what panelText wrote", () => {
    const layout: PanelLayout = {
      tabs: [
        {
          id: 3,
          title: "Work",
          icon: "git-branch",
          components: [place("files"), { component: "changes", beside: true, folded: true }],
        },
        { id: 1, title: "Talk", icon: null, components: [] },
      ],
      foot: [place("facts"), { component: "processes", beside: true, folded: false }],
    };
    expect(panelLayout(panelText(layout))).toEqual(layout);
  });

  it("writes only what differs from a component placed plainly", () => {
    const text = panelText({
      tabs: [{ id: 0, title: "A", icon: null, components: [place("files")] }],
      foot: [],
    });
    expect(JSON.parse(text)).toEqual({
      version: 2,
      tabs: [{ id: 0, title: "A", icon: null, components: [{ component: "files" }] }],
      foot: [],
    });
  });

  it("gives tabs kept without an id, or with another's, the lowest free ones in order", () => {
    const tab = (id?: unknown) => ({ title: "New tab", icon: null, components: [], id });
    const read = panelLayout(
      JSON.stringify({ version: 2, tabs: [tab(), tab(1), tab("x"), tab(1), tab(0)], foot: [] }),
    );
    expect(read.tabs.map((one) => one.id)).toEqual([2, 1, 3, 4, 0]);
  });

  it("drops components and icons Adroit does not have, a second placing, and beside on a first", () => {
    const layout = panelLayout(
      JSON.stringify({
        tabs: [
          {
            title: "One",
            icon: "no-such-icon",
            components: [
              { component: "files", beside: true },
              { component: "gone" },
              "changes",
              { component: "files" },
            ],
          },
        ],
        foot: [{ component: "changes" }, { component: "facts", folded: true }],
      }),
    );
    expect(layout.tabs[0]?.icon).toBeNull();
    expect(layout.tabs[0]?.components).toEqual([place("files"), place("changes")]);
    expect(layout.foot).toEqual([
      { component: "facts", beside: false, folded: true },
      place("usage"),
      place("machine"),
    ]);
  });

  it("turns the arrangement kept before into tabs, the overview's parts in its own", () => {
    const layout = panelLayout(
      JSON.stringify({
        tabs: [
          { name: "changes", shown: true },
          { name: "overview", shown: true },
          { name: "files", shown: false },
        ],
        overview: [
          { name: "links", shown: true },
          { name: "facts", shown: false },
        ],
      }),
    );
    expect(titles(layout)).toEqual([
      "Changes",
      "Overview",
      "Requests",
      "Relays",
      "Timeline",
      "Correspondence",
      "Extensions",
    ]);
    expect(layout.tabs[0]).toEqual({
      id: 0,
      title: "Changes",
      icon: "git-commit",
      components: [place("changes")],
    });
    expect(names(layout.tabs[1]?.components ?? [])).toEqual([
      "links",
      "processes",
      "subagents",
      "background",
      "prompts",
      "images",
    ]);
    expect(layout.foot).toEqual([place("usage"), place("machine")]);
  });

  it("keeps the first tab of the arrangement kept before when it left them all out", () => {
    const layout = panelLayout(
      JSON.stringify({
        tabs: PANEL_COMPONENTS.map((name) => ({ name, shown: false })),
        overview: [],
      }),
    );
    expect(titles(layout)).toEqual(["Overview"]);
  });
});

describe("tabAfter", () => {
  const tabs = (...ids: number[]): PanelLayout => ({
    tabs: ids.map((id) => ({ id, title: "New tab", icon: null, components: [] })),
    foot: [],
  });

  it("follows the chosen tab to where it was moved, whatever the tabs are called", () => {
    expect(tabAfter(tabs(7, 3, 5), 2, tabs(5, 7, 3))).toBe(0);
  });

  it("follows the chosen tab when one before it is removed", () => {
    expect(tabAfter(tabs(7, 3, 5), 2, tabs(7, 5))).toBe(1);
  });

  it("is the tab in its place when the chosen one is removed, the last when none is", () => {
    expect(tabAfter(tabs(7, 3, 5), 1, tabs(7, 5))).toBe(1);
    expect(tabAfter(tabs(7, 3, 5), 2, tabs(7, 3))).toBe(1);
  });
});

describe("shownLayout", () => {
  const has =
    (...missing: string[]) =>
    (name: string) =>
      !missing.includes(name);

  it("leaves out what a session does not have, and a tab left with nothing it has", () => {
    const shown = shownLayout(defaultLayout(), has("requests", "relays", "processes"));
    expect(titles(shown)).toEqual([
      "Overview",
      "Files",
      "Changes",
      "Timeline",
      "Correspondence",
      "Extensions",
    ]);
    expect(names(shown.tabs[0]?.components ?? [])).not.toContain("processes");
  });

  it("keeps a tab that was made empty, as it was made", () => {
    const layout: PanelLayout = {
      tabs: [
        { id: 0, title: "Empty", icon: null, components: [] },
        { id: 1, title: "Files", icon: "files", components: [place("files")] },
      ],
      foot: [],
    };
    expect(shownLayout(layout, has())).toEqual(layout);
  });

  it("starts a line with the one that stood beside what was left out", () => {
    const layout: PanelLayout = {
      tabs: [
        {
          id: 0,
          title: "Work",
          icon: null,
          components: [place("requests"), { component: "files", beside: true, folded: false }],
        },
      ],
      foot: [place("relays"), { component: "facts", beside: true, folded: false }],
    };
    const shown = shownLayout(layout, has("requests", "relays"));
    expect(shown.tabs[0]?.components).toEqual([place("files")]);
    expect(shown.foot).toEqual([place("facts")]);
  });

  it("keeps the first tab, emptied, when the session has nothing any tab holds", () => {
    const shown = shownLayout(defaultLayout(), () => false);
    expect(shown.tabs).toEqual([
      { id: 0, title: "Overview", icon: "layout-dashboard", components: [] },
    ]);
  });
});
