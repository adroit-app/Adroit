import { assert, describe, expect, it } from "vitest";
import {
  activePane,
  activeTab,
  closePane,
  createLayout,
  openResource,
  panes,
  resizeSplit,
  splitPane,
  closeTab,
  selectTab,
  cycleTab,
  moveTab,
  paneToTab,
  mergeTabs,
  exchangePanes,
  equalize,
  serializeLayout,
  parseLayout,
  pruneLayout,
  type Resource,
} from "./layout.ts";

const session: Resource = { kind: "session", machine: "local", id: "session-a" };
const terminal: Resource = { kind: "terminal", machine: "local", id: "terminal-a" };

describe("the content's tabs and split windows", () => {
  it("splits the focused view beside or below it and focuses the new duplicate", () => {
    const first = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    const beside = splitPane(first, "p1", "columns", { split: "s1", pane: "p2" });
    expect(activeTab(beside)?.root).toMatchObject({ kind: "split", axis: "columns", ratio: 0.5 });
    expect(visible(beside).map((pane) => pane.resource)).toEqual([session, session]);
    expect(activePane(beside)?.id).toBe("p2");
    const below = splitPane(beside, "p2", "rows", { split: "s2", pane: "p3" }, terminal);
    expect(activeTab(below)?.root).toMatchObject({ second: { kind: "split", axis: "rows" } });
    expect(activePane(below)?.resource).toEqual(terminal);
    expect(visible(below).map((pane) => pane.id)).toEqual(["p1", "p2", "p3"]);
    expect(activeTab(first)?.root.kind).toBe("pane");
    const resized = resizeSplit(below, "s1", 0.3);
    expect(activeTab(resized)?.root).toMatchObject({ ratio: 0.3 });
    for (const invalid of [0, 1, -1, Number.NaN, Infinity])
      expect(resizeSplit(resized, "s1", invalid)).toBe(resized);
  });

  it("closes around the removed pane and returns focus to its neighboring view", () => {
    let layout = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    layout = splitPane(layout, "p1", "columns", { split: "s1", pane: "p2" });
    layout = splitPane(layout, "p2", "rows", { split: "s2", pane: "p3" }, terminal);
    const closed = closePane(layout, "p3");
    expect(visible(closed).map((pane) => pane.id)).toEqual(["p1", "p2"]);
    expect(activePane(closed)?.id).toBe("p2");
    expect(activeTab(closed)?.root).toMatchObject({
      kind: "split",
      second: { kind: "pane", id: "p2" },
    });
    const one = closePane(closed, "p2");
    expect(activeTab(one)?.root).toMatchObject({ kind: "pane", id: "p1" });
    expect(closePane(one, "p1")).toEqual(createLayout());
    expect(closePane(one, "already-closed")).toBe(one);
  });
  it("opens after the selected tab and finds an existing resource across tabs", () => {
    const empty = createLayout();
    const first = openResource(empty, session, { tab: "t1", pane: "p1" });
    const second = openResource(first, terminal, { tab: "t2", pane: "p2" });
    expect(second.tabs.map((tab) => tab.id)).toEqual(["t1", "t2"]);
    expect(activeTab(second)?.id).toBe("t2");
    expect(activePane(second)?.resource).toEqual(terminal);
    const again = openResource(second, session, { tab: "unused", pane: "unused-pane" });
    expect(again.tabs).toHaveLength(2);
    expect(activeTab(again)?.id).toBe("t1");
    expect(activePane(again)?.id).toBe("p1");
    expect(empty.tabs).toEqual([]);
    expect(activeTab(first)?.id).toBe("t1");
  });

  it("distinguishes machines and permits an explicit duplicate tab", () => {
    const first = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    const other = openResource(first, { ...session, machine: "remote" }, { tab: "t2", pane: "p2" });
    const duplicate = openResource(other, session, { tab: "t3", pane: "p3" }, true);
    expect(duplicate.tabs).toHaveLength(3);
    expect(activePane(duplicate)?.resource).toEqual(session);
    expect(duplicate.tabs.map((tab) => tab.focused)).toEqual(["p1", "p2", "p3"]);
  });
});

describe("restoring and rearranging a layout", () => {
  const two = () =>
    openResource(openResource(createLayout(), session, { tab: "t1", pane: "p1" }), terminal, {
      tab: "t2",
      pane: "p2",
    });
  it("retains each tab's focused pane, cycles, reorders and returns to the previously used tab on close", () => {
    let layout = splitPane(two(), "p1", "rows", { split: "s1", pane: "p3" });
    layout = selectTab(layout, "t2");
    expect(activePane(cycleTab(layout, 1))?.id).toBe("p3");
    expect(activePane(cycleTab(layout, -1))?.id).toBe("p3");
    layout = moveTab(layout, "t2", 0);
    expect(layout.tabs.map((tab) => tab.id)).toEqual(["t2", "t1"]);
    expect(activeTab(closeTab(layout, "t2"))?.id).toBe("t1");
    expect(closeTab(closeTab(layout, "t2"), "t1")).toEqual(createLayout());
    expect(selectTab(layout, "missing")).toBe(layout);
  });
  it("moves a pane into its own tab and merges complete split trees without discarding any view", () => {
    const layout = splitPane(two(), "p2", "rows", { split: "s1", pane: "p3" }, session);
    const extracted = paneToTab(layout, "p3", "t3");
    expect(extracted.tabs.map((tab) => tab.id)).toEqual(["t1", "t2", "t3"]);
    expect(activePane(extracted)?.id).toBe("p3");
    expect(extracted.tabs[1]?.root).toMatchObject({ kind: "pane", id: "p2" });
    const merged = mergeTabs(extracted, "t3", "t1", "s2");
    expect(merged.tabs.map((tab) => tab.id)).toEqual(["t1", "t2"]);
    expect(activeTab(merged)?.id).toBe("t1");
    expect(activePane(merged)?.id).toBe("p3");
    expect(visible(merged).map((pane) => pane.id)).toEqual(["p1", "p3"]);
    expect(paneToTab(merged, "p2", "unused")).toBe(merged);
  });
  it("exchanges resources and equalizes all splits while keeping the input immutable", () => {
    const layout = resizeSplit(
      splitPane(two(), "p1", "columns", { split: "s1", pane: "p3" }, terminal),
      "s1",
      0.25,
    );
    const exchanged = exchangePanes(layout, "p1", "p3");
    expect(visible(exchanged).map((pane) => pane.resource)).toEqual([terminal, session]);
    expect(activePane(exchanged)?.id).toBe("p3");
    expect(activeTab(equalize(exchanged))?.root).toMatchObject({ ratio: 0.5 });
    expect(activeTab(layout)?.root).toMatchObject({ ratio: 0.25 });
  });
  it("round-trips split geometry and machine identities, and collapses unavailable resources", () => {
    let layout = splitPane(
      two(),
      "p2",
      "rows",
      { split: "s1", pane: "p3" },
      { kind: "file", machine: "remote", path: "/a.ts" },
    );
    layout = resizeSplit(layout, "s1", 0.3);
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
    const pruned = pruneLayout(layout, (resource) => resource.kind !== "terminal");
    expect(pruned.tabs[1]?.root).toMatchObject({ kind: "pane", id: "p3" });
    expect(pruneLayout(layout, () => false)).toEqual(createLayout());
    expect(pruneLayout(layout, () => true)).toBe(layout);
  });
  it("refuses malformed storage rather than restoring ambiguous identities or invalid focus", () => {
    const layout = two();
    const bad = [
      "not json",
      "null",
      "{}",
      JSON.stringify({ ...layout, version: 2 }),
      JSON.stringify({ ...layout, active: "missing" }),
      JSON.stringify({ ...layout, tabs: [layout.tabs[0], layout.tabs[0]] }),
      JSON.stringify({ ...layout, tabs: [{ ...layout.tabs[0], focused: "missing" }] }),
      JSON.stringify({
        ...layout,
        tabs: [
          {
            ...layout.tabs[0],
            root: {
              kind: "pane",
              id: "p1",
              resource: { kind: "unknown", machine: "local", id: "x" },
            },
          },
        ],
      }),
    ];
    for (const text of bad) expect(parseLayout(text)).toEqual(createLayout());
    const split = splitPane(layout, "p1", "rows", { split: "s1", pane: "p3" });
    for (const ratio of [0, 1, null, "0.5"]) {
      const data = JSON.parse(serializeLayout(split));
      data.tabs[0].root.ratio = ratio;
      expect(parseLayout(JSON.stringify(data))).toEqual(createLayout());
    }
    expect(() => splitPane(layout, "p1", "rows", { split: "p2", pane: "p3" })).toThrow();
  });
});

it("preserves a surviving previous tab when the active tab is merged", () => {
  let layout = createLayout();
  for (const id of ["a", "b", "c", "d"])
    layout = openResource(layout, { ...session, id }, { tab: id, pane: `p-${id}` });
  layout = selectTab(layout, "a");
  const merged = mergeTabs(layout, "a", "b", "s1");
  expect(merged.previous).toBe("d");
  expect(activeTab(closeTab(merged, "b"))?.id).toBe("d");
});

it("does not coerce malformed resource kinds into valid ones", () => {
  const layout = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
  const data = JSON.parse(serializeLayout(layout));
  data.tabs[0].root.resource.kind = ["session"];
  expect(parseLayout(JSON.stringify(data))).toEqual(createLayout());
});

function visible(layout: ReturnType<typeof createLayout>) {
  const tab = activeTab(layout);
  assert(tab);
  return panes(tab.root);
}
