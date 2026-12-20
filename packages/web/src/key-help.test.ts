import { describe, expect, it } from "vitest";
import { helpGroups } from "./key-help.ts";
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
});
