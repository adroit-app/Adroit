import { assert, describe, expect, it } from "vitest";
import {
  activePane,
  activeTab,
  closePane,
  closeTab,
  createLayout,
  cycleTab,
  describedBy,
  edgePane,
  equalize,
  everyPane,
  exchangeFocused,
  exchangePanes,
  focusPane,
  type Layout,
  leavePane,
  mergeTabs,
  movePane,
  movePaneToEdge,
  moveSession,
  moveTab,
  neighbour,
  onlyPane,
  openedFrom,
  openInPlace,
  openResource,
  panes,
  paneToTab,
  parseLayout,
  pruneLayout,
  type Resource,
  replaceResource,
  resizeFocused,
  resizeSplit,
  resourceKey,
  rotatePanes,
  selectTab,
  serializeLayout,
  splitPane,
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

describe("opening in place of what is shown", () => {
  const other: Resource = { ...session, id: "session-b" };
  const unused = { tab: "unused", pane: "unused-pane" };

  it("gives the focused pane another view, leaving the other tabs and the split alone", () => {
    let layout = openResource(createLayout(), other, { tab: "t1", pane: "p1" });
    layout = openResource(layout, session, { tab: "t2", pane: "p2" });
    layout = splitPane(layout, "p2", "columns", { split: "s1", pane: "p3" });
    const opened = openInPlace(layout, terminal, unused);
    expect(opened.tabs.map((tab) => tab.id)).toEqual(["t1", "t2"]);
    expect(opened.tabs[0]).toEqual(layout.tabs[0]);
    expect(visible(opened).map((pane) => [pane.id, pane.resource])).toEqual([
      ["p2", session],
      ["p3", terminal],
    ]);
    expect(activePane(opened)?.id).toBe("p3");
  });

  it("selects the view already showing it, replacing nothing", () => {
    let layout = openResource(createLayout(), other, { tab: "t1", pane: "p1" });
    layout = openResource(layout, session, { tab: "t2", pane: "p2" });
    const opened = openInPlace(layout, other, unused);
    expect(opened.tabs).toEqual(layout.tabs);
    expect(activePane(opened)?.id).toBe("p1");
  });

  it("opens the first tab when nothing is shown", () => {
    const opened = openInPlace(createLayout(), session, { tab: "t1", pane: "p1" });
    expect(opened).toEqual(openResource(createLayout(), session, { tab: "t1", pane: "p1" }));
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
  it("exchanges complete views while focus stays in its physical slot", () => {
    const layout = resizeSplit(
      splitPane(two(), "p1", "columns", { split: "s1", pane: "p3" }, terminal),
      "s1",
      0.25,
    );
    const exchanged = exchangePanes(layout, "p1", "p3");
    expect(visible(exchanged).map((pane) => pane.resource)).toEqual([terminal, session]);
    expect(visible(exchanged)[0]).toBe(visible(layout)[1]);
    expect(visible(exchanged)[1]).toBe(visible(layout)[0]);
    expect(activePane(exchanged)?.id).toBe("p1");
    expect(activeTab(equalize(exchanged))?.root).toMatchObject({ ratio: 0.5 });
    expect(activeTab(layout)?.root).toMatchObject({ ratio: 0.25 });
  });
  it("round-trips split geometry and machine identities, and collapses unavailable resources", () => {
    let layout = splitPane(
      two(),
      "p2",
      "rows",
      { split: "s1", pane: "p3" },
      { kind: "edit", machine: "remote", path: "/a.ts" },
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

describe("rearranging panes without replacing their views", () => {
  const three = () => {
    let layout = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    layout = splitPane(layout, "p1", "columns", { split: "s1", pane: "p2" }, terminal);
    return splitPane(layout, "p2", "columns", { split: "s2", pane: "p3" });
  };
  it("gives every same-axis part an equal share even across binary branches", () => {
    const original = three();
    const balanced = equalize(original);
    expect(activeTab(balanced)?.root).toMatchObject({ ratio: 1 / 3, second: { ratio: 0.5 } });
    expect(activeTab(original)?.root).toMatchObject({ ratio: 0.5 });
    const mixed = splitPane(original, "p3", "rows", { split: "s3", pane: "p4" });
    expect(activeTab(equalize(mixed))?.root).toMatchObject({
      ratio: 1 / 3,
      second: { ratio: 0.5, second: { axis: "rows", ratio: 0.5 } },
    });
  });
  it("swaps focused siblings without losing identity and rotates with focus following the view", () => {
    const original = three();
    const swapped = exchangeFocused(focusPane(original, "p1"));
    expect(visible(swapped).map((pane) => pane.id)).toEqual(["p2", "p1", "p3"]);
    expect(activePane(swapped)?.id).toBe("p2");
    const rotated = rotatePanes(original);
    expect(visible(rotated).map((pane) => pane.id)).toEqual(["p3", "p1", "p2"]);
    expect(activePane(rotated)?.id).toBe("p3");
    expect(activeTab(rotated)?.root).toMatchObject({ ratio: 0.5, second: { ratio: 0.5 } });
    for (const pane of visible(original)) expect(visible(rotated)).toContain(pane);
    const mixed = splitPane(original, "p3", "rows", { split: "s3", pane: "p4" });
    expect(visible(rotatePanes(focusPane(mixed, "p1"))).map((pane) => pane.id)).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
    ]);
    const besideSplit = focusPane(mixed, "p2");
    expect(exchangeFocused(besideSplit)).toBe(besideSplit);
  });
  it("keeps only the chosen live pane and preserves other tabs", () => {
    const original = three();
    const extra = openResource(original, { ...session, id: "other" }, { tab: "t2", pane: "p4" });
    const only = onlyPane(extra, "p2");
    expect(only.tabs).toHaveLength(2);
    expect(only.tabs[0]?.root).toBe(visible(original)[1]);
    expect(activePane(only)?.id).toBe("p2");
    expect(onlyPane(extra, "missing")).toBe(extra);
  });
  it("moves a view beside another tab's view and removes its emptied source tab", () => {
    const original = openResource(
      openResource(createLayout(), session, { tab: "t1", pane: "p1" }),
      terminal,
      { tab: "t2", pane: "p2" },
    );
    const moved = movePane(original, "p1", "p2", "up", "s1");
    expect(moved.tabs).toHaveLength(1);
    expect(activeTab(moved)?.root).toMatchObject({
      axis: "rows",
      first: { id: "p1" },
      second: { id: "p2" },
    });
    expect(activePane(moved)?.id).toBe("p1");
    expect(moved.previous).toBeNull();
    expect(parseLayout(serializeLayout(moved))).toEqual(moved);
    const same = movePane(three(), "p3", "p1", "left", "s3");
    expect(visible(same).map((pane) => pane.id)).toEqual(["p3", "p1", "p2"]);
    expect(movePane(original, "p1", "p1", "left", "unused")).toBe(original);
    expect(movePane(original, "p1", "missing", "left", "unused")).toBe(original);
  });
  it("moves a pane to the whole tab edge with one equal share of its axis", () => {
    const original = three();
    const moved = movePaneToEdge(original, "p3", "left", "s3");
    expect(activeTab(moved)?.root).toMatchObject({
      axis: "columns",
      ratio: 1 / 3,
      first: { id: "p3" },
    });
    expect(activePane(moved)?.id).toBe("p3");
    expect(visible(moved)[0]).toBe(visible(original)[2]);
    const below = movePaneToEdge(original, "p2", "down", "s3");
    expect(activeTab(below)?.root).toMatchObject({
      axis: "rows",
      ratio: 0.5,
      second: { id: "p2" },
    });
    expect(() => movePaneToEdge(original, "p2", "left", "p1")).toThrow();
  });
  it("enters a tab by a pane along the edge come from, the focused one first", () => {
    const first = openResource(createLayout(), session, { tab: "t1", pane: "a" });
    const beside = splitPane(first, "a", "columns", { split: "s1", pane: "b" }, terminal);
    const layout = splitPane(beside, "b", "rows", { split: "s2", pane: "c" });
    expect(edgePane(focusPane(layout, "c"), "right")).toBe("c");
    const left = focusPane(layout, "a");
    expect(edgePane(left, "right", "c")).toBe("c");
    expect(edgePane(resizeSplit(left, "s2", 0.3), "right")).toBe("c");
    expect(edgePane(resizeSplit(left, "s2", 0.7), "right")).toBe("b");
    expect(edgePane(focusPane(layout, "b"), "left")).toBe("a");
    expect(edgePane(createLayout(), "left")).toBeUndefined();
  });
  it("finds a touching pane in the requested direction and prefers the previous neighbor", () => {
    const layout = splitPane(three(), "p1", "rows", { split: "s3", pane: "p4" });
    expect(neighbour(layout, "p1", "down")).toBe("p4");
    expect(neighbour(layout, "p4", "right")).toBe("p2");
    expect(neighbour(layout, "p2", "left")).toBe("p1");
    expect(neighbour(layout, "p2", "left", "p4")).toBe("p4");
    expect(neighbour(layout, "p1", "left")).toBeUndefined();
    expect(neighbour(layout, "missing", "left")).toBeUndefined();
    const otherTab = openResource(layout, { ...terminal, id: "other" }, { tab: "t2", pane: "p5" });
    const swapped = exchangePanes(otherTab, "p1", "p5");
    expect(swapped.tabs[0]?.focused).toBe("p4");
    expect(swapped.tabs[1]?.focused).toBe("p1");
    expect(parseLayout(serializeLayout(swapped))).toEqual(swapped);
  });
});

function visible(layout: ReturnType<typeof createLayout>) {
  const tab = activeTab(layout);
  assert(tab);
  return panes(tab.root);
}

it("rebinds one pane to a continued execution without changing its identity or siblings", () => {
  const source: Resource = { kind: "session", machine: "m", id: "old" };
  const next: Resource = { ...source, id: "new" };
  const layout = splitPane(
    openResource(createLayout(), source, { tab: "t", pane: "p1" }),
    "p1",
    "columns",
    { split: "s", pane: "p2" },
  );
  const rebound = replaceResource(layout, "p1", next);
  expect(visible(rebound).map((pane) => [pane.id, pane.resource])).toEqual([
    ["p1", next],
    ["p2", source],
  ]);
  expect(rebound.active).toBe(layout.active);
  expect(activeTab(rebound)?.focused).toBe(activeTab(layout)?.focused);
  expect(replaceResource(rebound, "missing", source)).toBe(rebound);
  expect(parseLayout(serializeLayout(rebound))).toEqual(rebound);
});

describe("resizing the focused window", () => {
  it("grows or shrinks the focused window along the nearest split of that axis", () => {
    let layout = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    layout = splitPane(layout, "p1", "columns", { split: "s1", pane: "p2" });
    layout = splitPane(layout, "p2", "rows", { split: "s2", pane: "p3" }, terminal);
    // p3 is right of p1, below p2: wider takes from the left, taller from above.
    const wider = resizeFocused(layout, "columns", 0.1);
    expect(activeTab(wider)?.root).toMatchObject({ id: "s1", ratio: 0.4 });
    const taller = resizeFocused(layout, "rows", 0.1);
    expect(activeTab(taller)?.root).toMatchObject({ second: { id: "s2", ratio: 0.4 } });
    const narrower = resizeFocused(focusPane(layout, "p1"), "columns", -0.1);
    expect(activeTab(narrower)?.root).toMatchObject({ ratio: 0.4 });
  });

  it("stops short of either edge, and leaves a window with no split of that axis as it is", () => {
    let layout = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    expect(resizeFocused(layout, "columns", 0.1)).toBe(layout);
    layout = splitPane(layout, "p1", "columns", { split: "s1", pane: "p2" });
    expect(resizeFocused(layout, "rows", 0.1)).toBe(layout);
    let grown = layout;
    for (let step = 0; step < 20; step++) grown = resizeFocused(grown, "columns", 0.1);
    expect(activeTab(grown)?.root).toMatchObject({ ratio: 0.1 });
    const dragged = resizeSplit(layout, "s1", 0.05);
    expect(resizeFocused(focusPane(dragged, "p1"), "columns", -0.1)).toEqual(
      focusPane(dragged, "p1"),
    );
  });
});

describe("a file opened from a session's details", () => {
  const file: Resource = { kind: "file", machine: "local", path: "/src/a.ts", from: "session-a" };
  const opened = (resource: Resource) =>
    openResource(createLayout(), resource, { tab: "t1", pane: "p1" });

  it("is described by that session, also once the layout is read back", () => {
    const kept = parseLayout(serializeLayout(opened(file)));
    expect(describedBy(activePane(kept)?.resource ?? terminal)).toEqual(session);
  });

  it("is described by the session that opened it last", () => {
    const again = openResource(
      opened(file),
      { ...file, from: "session-b" },
      { tab: "t2", pane: "p2" },
    );
    expect(again.tabs).toHaveLength(1);
    expect(describedBy(activePane(again)?.resource ?? terminal)).toMatchObject({ id: "session-b" });
  });

  it("is described by it in an editor too, wherever that runs", () => {
    const remote: Resource = { kind: "session", machine: "remote", id: "session-a" };
    const views: Resource[] = [
      { kind: "file", machine: "remote", path: "/src/a.ts" },
      { kind: "edit", machine: "remote", path: "/src/a.ts" },
      { kind: "terminal", machine: "local", id: "nvim" },
    ];
    for (const view of views) {
      const kept = parseLayout(serializeLayout(opened(openedFrom(view, remote))));
      const shown = activePane(kept)?.resource;
      expect(shown && resourceKey(shown)).toBe(resourceKey(view));
      expect(shown && describedBy(shown)).toEqual(remote);
    }
  });

  it("stays described by it, and by it alone, when selected again from elsewhere", () => {
    const beside = openResource(
      opened(file),
      { ...file, from: "session-b" },
      { tab: "t2", pane: "p2" },
      true,
    );
    const plain: Resource = { kind: "file", machine: "local", path: "/src/a.ts" };
    const again = openResource(beside, plain, { tab: "t3", pane: "p3" });
    expect(activePane(again)).toEqual(activePane(beside));
    expect(describedBy(activePane(again)?.resource ?? terminal)).toMatchObject({ id: "session-b" });
  });

  it("describes itself as little as any other view when no session opened it", () => {
    expect(describedBy({ kind: "file", machine: "local", path: "/src/a.ts" })).toBeUndefined();
    expect(describedBy(session)).toBeUndefined();
  });
});

it("shows a session from the environment it moved to, wherever it was shown, and nothing else", () => {
  const moved: Resource = { kind: "session", machine: "m", id: "s1" };
  const stays: Resource = { kind: "session", machine: "m", id: "s2" };
  const terminal: Resource = { kind: "terminal", machine: "m", id: "s1" };
  const layout = openResource(
    splitPane(
      openResource(createLayout(), moved, { tab: "t1", pane: "p1" }),
      "p1",
      "columns",
      { split: "s", pane: "p2" },
      stays,
    ),
    terminal,
    { tab: "t2", pane: "p3" },
  );

  const next = moveSession(layout, "m", "m@work", "s1");

  expect(
    next.tabs.flatMap((tab) => panes(tab.root)).map((pane) => [pane.id, pane.resource]),
  ).toEqual([
    ["p1", { ...moved, machine: "m@work" }],
    ["p2", stays],
    ["p3", terminal],
  ]);
  expect(next.active).toBe(layout.active);
  expect(moveSession(next, "m", "m@work", "s1")).toBe(next);
});

describe("a file opened in place of the session it was opened from", () => {
  const file = (path: string, from = "session-a"): Resource => ({
    kind: "file",
    machine: "local",
    path,
    from,
  });
  const a = file("/a.ts");
  const start = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
  const inPlace = openInPlace(start, a, { tab: "t2", pane: "p2" });
  const panesOf = (layout: Layout) =>
    layout.tabs.flatMap((tab) => panes(tab.root)).map((pane) => [pane.id, pane.resource]);
  const behind = (layout: Layout) => activePane(layout)?.behind;

  it("takes the session's place and keeps the session's own pane behind it", () => {
    expect(panesOf(inPlace)).toEqual([["p2", a]]);
    expect(activePane(inPlace)?.id).toBe("p2");
    expect(behind(inPlace)).toEqual({ kind: "pane", id: "p1", resource: session });
    expect(everyPane(inPlace).map((pane) => pane.id)).toEqual(["p2", "p1"]);
  });

  it("keeps the session behind through further files of the same session", () => {
    const next = openInPlace(inPlace, file("/b.ts"), { tab: "t3", pane: "p3" });
    expect(panesOf(next)).toEqual([["p2", file("/b.ts")]]);
    expect(behind(next)?.id).toBe("p1");
  });

  it("keeps the session behind while the file goes between its viewer and an editor", () => {
    for (const editor of [
      openedFrom({ kind: "edit", machine: "local", path: "/a.ts" }, session),
      openedFrom({ kind: "terminal", machine: "local", id: "nvim" }, session),
    ]) {
      const edited = replaceResource(inPlace, "p2", editor);
      expect(panesOf(edited)).toEqual([["p2", editor]]);
      expect(behind(edited)?.id).toBe("p1");
      expect(behind(replaceResource(edited, "p2", a))?.id).toBe("p1");
      const continued = replaceResource(edited, "p1", {
        kind: "session",
        machine: "local",
        id: "session-c",
      });
      expect(describedBy(activePane(continued)?.resource ?? terminal)).toMatchObject({
        id: "session-c",
      });
    }
  });

  it("lets the session go once something else takes the place", () => {
    for (const other of [terminal, file("/c.ts", "session-b")]) {
      const next = openInPlace(inPlace, other, { tab: "t3", pane: "p3" });
      expect(panesOf(next)).toEqual([["p2", other]]);
      expect(behind(next)).toBeUndefined();
    }
  });

  it("brings the session back in its own pane when it is opened again, or the file is left", () => {
    for (const back of [
      openResource(inPlace, session, { tab: "t3", pane: "p3" }),
      openInPlace(inPlace, session, { tab: "t3", pane: "p3" }),
      leavePane(inPlace, "p2"),
    ])
      expect(back).toEqual(start);
  });

  it("is closed whole with its tab, and left as any other pane with nothing behind", () => {
    expect(closeTab(inPlace, "t1")).toEqual(createLayout());
    expect(leavePane(start, "p1")).toEqual(createLayout());
  });

  it("leaves a session shown beside it where it is", () => {
    const split = splitPane(start, "p1", "columns", { split: "s1", pane: "p2" }, terminal);
    const next = openInPlace(split, a, { tab: "t3", pane: "p3" });
    expect(panesOf(next)).toEqual([
      ["p1", session],
      ["p2", a],
    ]);
    expect(behind(next)).toBeUndefined();
  });

  it("comes back with its session when the layout is read back, but not with anything else", () => {
    expect(parseLayout(serializeLayout(inPlace))).toEqual(inPlace);
    const text = serializeLayout(inPlace);
    for (const broken of [
      text.replace('"id":"p1"', '"id":"p2"'),
      text.replace('"id":"session-a"', '"id":""'),
      text.replace('"kind":"session"', '"kind":"terminal"'),
    ]) {
      expect(broken).not.toBe(text);
      expect(parseLayout(broken)).toEqual(createLayout());
    }
  });

  it("follows the session behind it to another environment and to a continued execution", () => {
    const moved = moveSession(inPlace, "local", "local@work", "session-a");
    expect(behind(moved)?.resource).toEqual({ ...session, machine: "local@work" });
    const continued: Resource = { ...session, id: "session-b" };
    const rebound = replaceResource(inPlace, "p1", continued);
    expect(behind(rebound)?.resource).toEqual(continued);
    expect(panesOf(rebound)).toEqual([["p2", file("/a.ts", "session-b")]]);
  });

  it("stays when only the session behind it is pruned", () => {
    const next = pruneLayout(inPlace, (one) => one.kind !== "session");
    expect(panesOf(next)).toEqual([["p2", a]]);
    expect(behind(next)).toBeUndefined();
    expect(pruneLayout(inPlace, () => true)).toBe(inPlace);
    expect(pruneLayout(inPlace, (one) => one.kind === "session")).toEqual(start);
  });

  it("never gives a new pane the id of the one behind", () => {
    expect(() => splitPane(inPlace, "p2", "rows", { split: "s1", pane: "p1" })).toThrow();
  });
});

describe("a web page", () => {
  const page: Resource = { kind: "page", machine: "local", id: "a", url: "http://localhost:5173/" };
  const open = (resource: Resource) =>
    openResource(createLayout(), resource, { tab: "t", pane: "p" });

  it("stays the page it is as it goes elsewhere", () => {
    const moved: Resource = { ...page, url: "https://example.com/", title: "Example" };
    expect(resourceKey(moved)).toBe(resourceKey(page));
    const layout = replaceResource(open(page), "p", moved);
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
  });

  it("is not read back at an address no page is at", () => {
    const text = serializeLayout(open(page)).replace("http:", "file:");
    expect(parseLayout(text)).toEqual(createLayout());
  });
});
