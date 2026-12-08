import { describe, expect, it } from "vitest";
import { activePane, activeTab, closePane, createLayout, openResource, panes, resizeSplit, splitPane, type Resource } from "./layout.ts";

const session: Resource = { kind: "session", machine: "local", id: "session-a" };
const terminal: Resource = { kind: "terminal", machine: "local", id: "terminal-a" };

describe("the content's tabs and split windows", () => {
  it("splits the focused view beside or below it and focuses the new duplicate", () => {
    const first = openResource(createLayout(), session, { tab: "t1", pane: "p1" });
    const beside = splitPane(first, "p1", "columns", { split: "s1", pane: "p2" });
    expect(activeTab(beside)?.root).toMatchObject({ kind: "split", axis: "columns", ratio: 0.5 });
    expect(panes(activeTab(beside)!.root).map((pane) => pane.resource)).toEqual([session, session]);
    expect(activePane(beside)?.id).toBe("p2");
    const below = splitPane(beside, "p2", "rows", { split: "s2", pane: "p3" }, terminal);
    expect(activeTab(below)?.root).toMatchObject({ second: { kind: "split", axis: "rows" } });
    expect(activePane(below)?.resource).toEqual(terminal);
    expect(panes(activeTab(below)!.root).map((pane) => pane.id)).toEqual(["p1", "p2", "p3"]);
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
    expect(panes(activeTab(closed)!.root).map((pane) => pane.id)).toEqual(["p1", "p2"]);
    expect(activePane(closed)?.id).toBe("p2");
    expect(activeTab(closed)?.root).toMatchObject({ kind: "split", second: { kind: "pane", id: "p2" } });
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
