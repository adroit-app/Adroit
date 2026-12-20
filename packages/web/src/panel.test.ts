import { describe, expect, it } from "vitest";
import {
  componentInfo,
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
  it("gives the overview and the chat their parts and every other view a tab of its own", () => {
    const layout = defaultLayout();
    expect(titles(layout)).toEqual([
      "Overview",
      "Activity",
      "Chat",
      "Files",
      "Changes",
      "Timeline",
      "GitHub",
      "Messages",
    ]);
    expect(names(layout.tabs[0]?.components ?? [])).toEqual([
      "status",
      "timeline",
      "changed",
      "extension:adroit.github/branch",
      "running",
      "links",
    ]);
    expect(names(layout.tabs[2]?.components ?? [])).toEqual(["prompts", "links", "images"]);
    expect(layout.tabs.every((tab) => tab.icon !== null)).toBe(true);
    expect(layout.foot).toEqual([place("usage"), place("machine")]);
  });

  it("places every component Adroit has, the plan whole rather than in short", () => {
    const layout = defaultLayout();
    const all = [...layout.tabs.flatMap((tab) => names(tab.components)), ...names(layout.foot)];
    expect(PANEL_COMPONENTS.filter((name) => !all.includes(name))).toEqual(["tasks"]);
  });

  it("describes each component with a title, an icon and what it shows", () => {
    for (const name of PANEL_COMPONENTS) {
      expect(componentInfo(name).title).not.toBe("");
      expect(componentInfo(name).about).not.toBe("");
    }
  });

  it("names a section by its extension: as Adroit knows it, as it is told, or by its id", () => {
    expect(componentInfo("extension:adroit.github/pulls", "Pulls")).toMatchObject({
      title: "Pull requests",
      kind: "GitHub",
    });
    expect(componentInfo("extension:me.disk-use/by-folder", "Folders")).toMatchObject({
      title: "Folders",
      kind: "Disk use",
    });
    expect(componentInfo("extension:me.disk-use/by-folder").title).toBe("By folder");
  });
});

describe("panelLayout", () => {
  it("moves previously fixed meters into an older layout's foot without changing its tabs", () => {
    const old = { tabs: [{ title: "Mine", icon: null, components: [place("status")] }], foot: [] };
    const read = panelLayout(JSON.stringify(old));
    expect(read.tabs).toEqual(old.tabs.map((tab) => ({ id: 0, ...tab })));
    expect(read.foot.map((one) => one.component)).toEqual(["usage", "machine"]);
    expect(panelLayout(panelText({ ...read, foot: [] })).foot).toEqual([]);
  });

  it("reads what was called facts as the status", () => {
    const old = { version: 2, tabs: [{ title: "A", icon: null, components: ["facts"] }], foot: [] };
    expect(panelLayout(JSON.stringify(old)).tabs[0]?.components).toEqual([place("status")]);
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
      foot: [place("status"), { component: "activity", beside: true, folded: false }],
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

  it("drops components and icons Adroit does not have, a second placing in one tab, and beside on a first", () => {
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
        foot: [{ component: "status", folded: true }, "status"],
      }),
    );
    expect(layout.tabs[0]?.icon).toBeNull();
    expect(layout.tabs[0]?.components).toEqual([place("files"), place("changes")]);
    expect(layout.foot).toEqual([
      { component: "status", beside: false, folded: true },
      place("usage"),
      place("machine"),
    ]);
  });

  it("keeps one component on several tabs and in the foot", () => {
    const tab = (id: number, ...components: string[]) => ({
      id,
      title: "T",
      icon: null,
      components,
    });
    const read = panelLayout(
      JSON.stringify({
        version: 2,
        tabs: [tab(0, "timeline", "files"), tab(1, "timeline")],
        foot: ["timeline"],
      }),
    );
    expect(read.tabs.map((one) => names(one.components))).toEqual([
      ["timeline", "files"],
      ["timeline"],
    ]);
    expect(names(read.foot)).toEqual(["timeline"]);
  });

  it("keeps the meters picked, leaving out those it does not know", () => {
    const usage = (shows: unknown) =>
      panelLayout(
        JSON.stringify({
          version: 2,
          tabs: [{ title: "T", icon: null, components: [] }],
          foot: [{ component: "usage", shows }],
        }),
      ).foot[0];
    expect(usage(["week", "gone", "context"])?.shows).toEqual(["context", "week"]);
    for (const kept of [undefined, "week", [], ["gone"]])
      expect(usage(kept)).toEqual(place("usage"));
    const layout = { tabs: [], foot: [{ ...place("usage"), shows: ["week"] }] };
    expect(JSON.parse(panelText(layout)).foot).toEqual([{ component: "usage", shows: ["week"] }]);
  });

  it("keeps a section of an extension, whether or not it is known here", () => {
    const kept = (component: string) =>
      names(
        panelLayout(
          JSON.stringify({ version: 2, tabs: [{ title: "T", components: [component] }], foot: [] }),
        ).tabs[0]?.components ?? [],
      );
    expect(kept("extension:me.disk/folders")).toEqual(["extension:me.disk/folders"]);
    for (const wrong of ["extension:me.disk", "extension:/folders", "me.disk/folders"])
      expect(kept(wrong)).toEqual([]);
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
          { name: "running", shown: true },
          { name: "facts", shown: false },
        ],
      }),
    );
    expect(titles(layout)).toEqual([
      "Changes",
      "Overview",
      "Activity",
      "Chat",
      "Timeline",
      "GitHub",
      "Messages",
    ]);
    expect(layout.tabs[0]).toEqual({
      id: 0,
      title: "Changes",
      icon: "git-commit",
      components: [place("changes")],
    });
    expect(names(layout.tabs[1]?.components ?? [])).toEqual([
      "links",
      "running",
      "timeline",
      "changed",
      "extension:adroit.github/branch",
    ]);
    expect(layout.foot).toEqual([place("usage"), place("machine")]);
  });

  it("keeps the first tab of the arrangement kept before when it left them all out", () => {
    const layout = panelLayout(
      JSON.stringify({
        tabs: ["overview", "chat", "added", ...PANEL_COMPONENTS].map((name) => ({
          name,
          shown: false,
        })),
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

describe("a layout kept with a tab for each of requests, relays and correspondence", () => {
  const kept = (...tabs: object[]) => panelLayout(JSON.stringify({ version: 2, tabs, foot: [] }));
  const tab = (id: number, title: string, ...components: string[]) => ({
    id,
    title,
    icon: "inbox",
    components: components.map((component) => ({ component })),
  });

  it("has one tab of messages in place of the first", () => {
    const layout = kept(
      tab(0, "Files", "files"),
      tab(1, "Requests", "requests"),
      tab(2, "Relays", "relays"),
      tab(3, "Correspondence", "correspondence"),
    );
    expect(layout.tabs.map((one) => [one.id, one.title, one.icon])).toEqual([
      [0, "Files", "inbox"],
      [1, "Messages", "arrows-exchange"],
    ]);
  });
  it("keeps the name the user gave, and a tab that holds more", () => {
    const layout = kept(tab(1, "Others", "relays"), tab(2, "Mine", "requests", "files"));
    expect(layout.tabs.map((one) => [one.title, names(one.components)])).toEqual([
      ["Others", ["messages"]],
      ["Mine", ["messages", "files"]],
    ]);
  });
  it("shows messages if the arrangement before tabs could be made showed any of them", () => {
    const layout = panelLayout(
      JSON.stringify({
        tabs: [
          { name: "overview" },
          { name: "requests", shown: false },
          { name: "correspondence", shown: true },
        ],
      }),
    );
    expect(titles(layout).filter((one) => one === "Messages")).toEqual(["Messages"]);
  });
});

describe("a layout kept with a place for what other extensions add", () => {
  const github = ["branch", "pulls", "issues"].map((id) => `extension:adroit.github/${id}`);
  const kept = (foot: string[], ...tabs: [string, ...string[]][]) =>
    panelLayout(
      JSON.stringify({
        version: 2,
        tabs: tabs.map(([title, ...components], id) => ({ id, title, icon: "puzzle", components })),
        foot,
      }),
    );
  const read = (layout: PanelLayout) =>
    layout.tabs.map((one) => [one.title, names(one.components)]);

  it("has what GitHub adds in its place, its tab called so unless the user named it", () => {
    const layout = kept([], ["Files", "files"], ["Extensions", "added"]);
    expect(read(layout)).toEqual([
      ["Files", ["files"]],
      ["GitHub", github],
    ]);
    expect(layout.tabs[1]?.icon).toBe("brand-github");
    expect(read(kept([], ["Mine", "added", "files"]))).toEqual([["Mine", [...github, "files"]]]);
    expect(names(kept(["added"], ["Files", "files"]).foot)).toEqual(github);
  });
  it("loses it, and the tab it stood alone on, where something of GitHub is placed", () => {
    const pulls = "extension:adroit.github/pulls";
    expect(
      read(kept([], ["Code", pulls], ["Extensions", "added"], ["Mine", "added", "files"])),
    ).toEqual([
      ["Code", [pulls]],
      ["Mine", ["files"]],
    ]);
  });
  it("shows no tab of GitHub if the arrangement before tabs could be made hid it", () => {
    const layout = panelLayout(
      JSON.stringify({ tabs: [{ name: "overview" }, { name: "added", shown: false }] }),
    );
    expect(titles(layout)).not.toContain("GitHub");
  });
});

describe("shownLayout", () => {
  const has =
    (...missing: string[]) =>
    (name: string) =>
      !missing.includes(name);

  it("leaves out what a session does not have, and a tab left with nothing it has", () => {
    const shown = shownLayout(defaultLayout(), has("messages", "running"));
    expect(titles(shown)).toEqual([
      "Overview",
      "Activity",
      "Chat",
      "Files",
      "Changes",
      "Timeline",
      "GitHub",
    ]);
    expect(names(shown.tabs[0]?.components ?? [])).not.toContain("running");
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
          components: [place("messages"), { component: "files", beside: true, folded: false }],
        },
      ],
      foot: [place("messages"), { component: "status", beside: true, folded: false }],
    };
    const shown = shownLayout(layout, has("messages"));
    expect(shown.tabs[0]?.components).toEqual([place("files")]);
    expect(shown.foot).toEqual([place("status")]);
  });

  it("keeps the first tab, emptied, when the session has nothing any tab holds", () => {
    const shown = shownLayout(defaultLayout(), () => false);
    expect(shown.tabs).toEqual([
      { id: 0, title: "Overview", icon: "layout-dashboard", components: [] },
    ]);
  });
});
