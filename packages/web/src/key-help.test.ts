import { describe, expect, it } from "vitest";
import { helpGroups, helpTopics } from "./key-help.ts";
import type { Bound } from "./keys.ts";

const bound = (area: Bound["area"], keys: string, action: Bound["action"], does = action) => ({
  area,
  keys,
  action,
  does,
});

describe("the keys help", () => {
  const bindings = [
    bound("global", "Mod+b", "tree.toggle"),
    bound("global", "F1", "keys.open"),
    bound("tree", "j", "tree.filter"),
    bound("tree", "Down", "tree.filter"),
    bound("details", "1", "details.tab_1"),
  ];

  it("lists the area the focus is in first, marked as here, then everywhere, then the rest", () => {
    const groups = helpGroups(bindings, "details");
    expect(groups.map((group) => [group.place, group.here])).toEqual([
      ["details", true],
      ["global", false],
      ["tree", false],
    ]);
  });

  it("lists everywhere first when the focus is in no area", () => {
    expect(helpGroups(bindings, undefined)[0]?.place).toBe("global");
  });

  it("gives an action one row with every key that runs it", () => {
    const tree = helpGroups(bindings, undefined).find((group) => group.place === "tree");
    expect(tree?.rows).toEqual([
      { action: "tree.filter", does: "tree.filter", keys: ["j", "Down"] },
    ]);
  });

  it("names and explains each area", () => {
    const global = helpGroups(bindings, undefined)[0];
    expect(global?.title).toBe("Global");
    expect(global?.hint).toMatch(/^Everywhere/);
  });

  it("marks a row a keys.toml changed", () => {
    const groups = helpGroups([{ ...bound("tree", "x", "tree.filter"), changed: true }], undefined);
    expect(groups[0]?.rows[0]?.changed).toBe(true);
  });

  const numbered = (keys: (n: number) => string) =>
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
      bound("global", keys(n), `tab.${n}` as Bound["action"], `Show tab ${n}` as Bound["action"]),
    );

  it("gives the nine numbered tabs one row, from the first key to the last", () => {
    const rows = helpGroups(numbered((n) => `Mod+${n}`))[0]?.rows;
    expect(rows).toEqual([
      { action: "tab.1", does: "Show tab 1 to 9", keys: ["Mod+1"], through: "Mod+9" },
    ]);
  });

  it("lists the numbered tabs one by one when a binding leaves the run", () => {
    const moved = numbered((n) => (n === 4 ? "Mod+x" : `Mod+${n}`));
    const changed = numbered((n) => `Mod+${n}`).map((one, at) =>
      at === 4 ? { ...one, changed: true as const } : one,
    );
    const twice = [
      ...numbered((n) => `Mod+${n}`),
      bound("global", "F2", "tab.2", "Show tab 2" as Bound["action"]),
    ];
    const missing = numbered((n) => `Mod+${n}`).slice(1);
    expect(helpGroups(moved)[0]?.rows).toHaveLength(9);
    expect(helpGroups(changed)[0]?.rows).toHaveLength(9);
    expect(helpGroups(twice)[0]?.rows).toHaveLength(9);
    expect(helpGroups(missing)[0]?.rows).toHaveLength(8);
  });

  it("parts what holds everywhere by what it acts on, losing no action", () => {
    const [global] = helpGroups([
      bound("global", "F1", "keys.open"),
      bound("global", "Mod+n", "session.new"),
      bound("global", "Mod+t", "terminal.new"),
      bound("global", "Mod+w", "tab.close"),
      bound("global", "Ctrl+q c", "pane.close"),
      bound("global", "Ctrl+q C", "program.stop"),
      bound("global", "Mod+p", "picker.open"),
    ]);
    if (global === undefined) throw new Error("nothing holds everywhere");
    expect(
      helpTopics(global).map((topic) => [topic.title, topic.rows.map((row) => row.action)]),
    ).toEqual([
      ["Window", ["keys.open", "picker.open"]],
      ["Sessions and terminals", ["session.new", "terminal.new", "program.stop"]],
      ["Tabs", ["tab.close"]],
      ["Panes", ["pane.close"]],
    ]);
  });

  it("leaves another area in one part without a title", () => {
    const tree = helpGroups(bindings).find((group) => group.place === "tree");
    if (tree === undefined) throw new Error("the tree has no bindings");
    expect(helpTopics(tree)).toEqual([{ rows: tree.rows }]);
  });
});
