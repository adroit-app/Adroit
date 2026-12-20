import { describe, expect, it } from "vitest";
import { type PanelLayout, type Placed, place } from "./panel.ts";
import {
  addTab,
  changeTab,
  dropped,
  lines,
  moveTab,
  placeAfter,
  placesOf,
  removeComponent,
  removeTab,
  setBeside,
  setFolded,
  setShown,
  shiftComponent,
  zoneAt,
} from "./panel-layout.ts";

const beside = (component: Placed["component"]): Placed => ({
  component,
  beside: true,
  folded: false,
});

const start = (): PanelLayout => ({
  tabs: [
    { id: 4, title: "One", icon: "files", components: [place("files"), place("changes")] },
    { id: 2, title: "Two", icon: null, components: [place("status")] },
  ],
  foot: [place("links")],
});

const names = (list: readonly Placed[] | undefined) => (list ?? []).map((one) => one.component);

describe("tabs", () => {
  it("adds an empty tab after the others, named and without an icon", () => {
    const layout = addTab(start());
    expect(layout.tabs[2]).toMatchObject({ title: "New tab", icon: null, components: [] });
  });

  it("never gives a new tab the id of another, a removed one's included", () => {
    const once = addTab(start());
    const again = addTab(removeTab(once, 2));
    const ids = [...once.tabs, ...again.tabs.slice(2)].map((tab) => tab.id);
    expect(new Set(ids).size).toBe(4);
  });

  it("removes a tab, but never the last one", () => {
    const one = removeTab(start(), 0);
    expect(one.tabs.map((tab) => tab.title)).toEqual(["Two"]);
    expect(removeTab(one, 0)).toEqual(one);
  });

  it("moves a tab along, stopping at either end", () => {
    expect(moveTab(start(), 0, 1).tabs.map((tab) => tab.title)).toEqual(["Two", "One"]);
    expect(moveTab(start(), 0, -1)).toEqual(start());
    expect(moveTab(start(), 1, 1)).toEqual(start());
  });

  it("renames a tab and changes its icon", () => {
    const layout = changeTab(changeTab(start(), 1, { title: "Talk" }), 1, { icon: "message" });
    expect(layout.tabs[1]).toMatchObject({ title: "Talk", icon: "message" });
    expect(changeTab(start(), 0, { icon: null }).tabs[0]?.icon).toBeNull();
  });
});

describe("components", () => {
  it("removes one; the one beside it then starts the line", () => {
    const layout: PanelLayout = {
      tabs: [{ id: 0, title: "A", icon: null, components: [place("files"), beside("changes")] }],
      foot: [],
    };
    expect(removeComponent(layout, 0, 0).tabs[0]?.components).toEqual([place("changes")]);
  });

  it("removes one beside another without moving the one after it off the line", () => {
    const layout: PanelLayout = {
      tabs: [
        {
          id: 0,
          title: "A",
          icon: null,
          components: [place("files"), beside("changes"), beside("status")],
        },
      ],
      foot: [],
    };
    expect(removeComponent(layout, 0, 1).tabs[0]?.components).toEqual([
      place("files"),
      beside("status"),
    ]);
  });

  it("shifts one along its slot", () => {
    expect(names(shiftComponent(start(), 0, 0, 1).tabs[0]?.components)).toEqual([
      "changes",
      "files",
    ]);
    expect(shiftComponent(start(), 0, 1, 1)).toEqual(start());
  });

  it("puts one beside the one before it, never the first", () => {
    expect(setBeside(start(), 0, 1, true).tabs[0]?.components[1]?.beside).toBe(true);
    expect(setBeside(start(), 0, 0, true)).toEqual(start());
  });

  it("folds one", () => {
    expect(setFolded(start(), "foot", 0, true).foot[0]?.folded).toBe(true);
  });

  it("finds everywhere a component is placed", () => {
    const layout = start();
    layout.tabs[1]?.components.push(place("links"));
    expect(placesOf(layout, "links")).toEqual([
      { slot: 1, at: 1 },
      { slot: "foot", at: 0 },
    ]);
    expect(placesOf(layout, "changes")).toEqual([{ slot: 0, at: 1 }]);
    expect(placesOf(layout, "images")).toEqual([]);
  });

  it("goes to the place on the tab shown, then to the next each time", () => {
    const places = [
      { slot: 0, at: 1 },
      { slot: 2, at: 0 },
      { slot: "foot" as const, at: 0 },
    ];
    expect(placeAfter(places, undefined, 2)).toEqual({ slot: 2, at: 0 });
    expect(placeAfter(places, undefined, 1)).toEqual({ slot: 0, at: 1 });
    expect(placeAfter(places, { slot: 2, at: 0 }, 2)).toEqual({ slot: "foot", at: 0 });
    expect(placeAfter(places, { slot: "foot", at: 0 }, 2)).toEqual({ slot: 0, at: 1 });
    expect(placeAfter([], undefined, 0)).toBeUndefined();
  });

  it("picks the meters drawn, but never takes the last one off", () => {
    const layout: PanelLayout = { tabs: [], foot: [place("machine")] };
    const pick = (from: PanelLayout, id: string, on: boolean) => setShown(from, "foot", 0, id, on);
    const fewer = pick(pick(layout, "storage", false), "gpu", false);
    expect(fewer.foot[0]?.shows).toEqual(["cpu", "memory"]);
    expect(pick(fewer, "storage", true).foot[0]?.shows).toEqual(["cpu", "memory", "storage"]);
    const last = pick(fewer, "cpu", false);
    expect(pick(last, "memory", false)).toEqual(last);
  });
});

describe("dropped", () => {
  it("places a new component before what it was dropped above, and chooses it", () => {
    const { layout, chosen } = dropped(
      start(),
      { component: "images" },
      { slot: 1, at: 0, beside: false },
    );
    expect(names(layout.tabs[1]?.components)).toEqual(["images", "status"]);
    expect(chosen).toEqual({ slot: 1, at: 0 });
  });

  it("places one beside the one it was dropped to the right of", () => {
    const { layout, chosen } = dropped(
      start(),
      { component: "images" },
      { slot: 0, at: 1, beside: true },
    );
    expect(layout.tabs[0]?.components).toEqual([
      place("files"),
      beside("images"),
      place("changes"),
    ]);
    expect(chosen).toEqual({ slot: 0, at: 1 });
  });

  it("moves one placed down its own slot, counting the place before it was taken out", () => {
    const { layout, chosen } = dropped(
      start(),
      { slot: 0, at: 0 },
      { slot: 0, at: 2, beside: false },
    );
    expect(names(layout.tabs[0]?.components)).toEqual(["changes", "files"]);
    expect(chosen).toEqual({ slot: 0, at: 1 });
  });

  it("carries one into another tab or the foot, as it shows but on a line of its own", () => {
    const folded: PanelLayout = setFolded(setBeside(start(), 0, 1, true), 0, 1, true);
    const { layout } = dropped(folded, { slot: 0, at: 1 }, { slot: "foot", at: 1, beside: false });
    expect(names(layout.tabs[0]?.components)).toEqual(["files"]);
    expect(layout.foot).toEqual([
      place("links"),
      { component: "changes", beside: false, folded: true },
    ]);
  });

  it("places one from the list besides where it already is", () => {
    const { layout, chosen } = dropped(
      start(),
      { component: "links" },
      { slot: 1, at: 1, beside: false },
    );
    expect(names(layout.foot)).toEqual(["links"]);
    expect(names(layout.tabs[1]?.components)).toEqual(["status", "links"]);
    expect(chosen).toEqual({ slot: 1, at: 1 });
  });

  it("moves one from the list within a tab that has it", () => {
    const { layout } = dropped(start(), { component: "files" }, { slot: 0, at: 2, beside: false });
    expect(names(layout.tabs[0]?.components)).toEqual(["changes", "files"]);
  });

  it("gives way where one is moved to a tab that has it", () => {
    const layout = start();
    layout.tabs[1]?.components.unshift(place("links"));
    const moved = dropped(layout, { slot: "foot", at: 0 }, { slot: 1, at: 2, beside: false });
    expect(moved.layout.foot).toEqual([]);
    expect(names(moved.layout.tabs[1]?.components)).toEqual(["status", "links"]);
    expect(moved.chosen).toEqual({ slot: 1, at: 1 });
  });

  it("leaves the layout as it was when one is dropped beside itself", () => {
    const { layout, chosen } = dropped(
      start(),
      { slot: 0, at: 1 },
      { slot: 0, at: 2, beside: true },
    );
    expect(layout).toEqual(start());
    expect(chosen).toEqual({ slot: 0, at: 1 });
  });
});

describe("lines", () => {
  it("groups each component with those beside it, keeping their places", () => {
    const grouped = lines([place("files"), beside("changes"), place("status")]);
    expect(grouped.map((line) => line.map((one) => [one.at, one.placed.component]))).toEqual([
      [
        [0, "files"],
        [1, "changes"],
      ],
      [[2, "status"]],
    ]);
  });
});

describe("zoneAt", () => {
  const box = { left: 100, top: 50, width: 200, height: 40 };

  it("puts it beside the one under the pointer on that one's right side", () => {
    expect(zoneAt(box, 245, 52, 0, 3)).toEqual({ slot: 0, at: 4, beside: true });
  });

  it("puts it above or below by the half the pointer is in, left of the right side", () => {
    expect(zoneAt(box, 110, 60, "foot", 3)).toEqual({ slot: "foot", at: 3, beside: false });
    expect(zoneAt(box, 239, 80, "foot", 3)).toEqual({ slot: "foot", at: 4, beside: false });
  });
});
