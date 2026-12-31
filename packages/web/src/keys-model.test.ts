import { describe, expect, it } from "vitest";
import type { KeyFile } from "./keys.ts";
import {
  addFor,
  clashes,
  clashesFor,
  EMPTY,
  keyProblem,
  listedIn,
  normalKeys,
  rebind,
  removedIn,
  removeFor,
  replaceFor,
  resetAction,
  resetIn,
  sections,
  typesText,
  unbind,
} from "./keys-model.ts";

const file = (changes: Partial<KeyFile>): KeyFile => ({ ...EMPTY, ...changes });

function action(of: KeyFile, name: string) {
  const found = sections(of)
    .flatMap((section) => section.actions)
    .find((one) => one.action === name);
  if (found === undefined) throw new Error(`${name} is listed nowhere`);
  return found;
}

describe("sections", () => {
  it("lists every action once, under the heading its name belongs to", () => {
    const listed = sections(EMPTY);
    const titles = listed.map((section) => section.title);
    expect(titles).toEqual([
      "Sessions",
      "Tree",
      "Files",
      "Tabs",
      "Application",
      "Panes",
      "Prompt",
      "Details",
    ]);
    const tree = listed.find((section) => section.title === "Application");
    expect(tree?.actions.map((one) => one.action)).toContain("tree.toggle");
    const names = listed.flatMap((section) => section.actions.map((one) => one.action));
    expect(new Set(names).size).toBe(names.length);
    const under = (title: string) =>
      listed.find((section) => section.title === title)?.actions.map((one) => one.action);
    expect(under("Sessions")).toContain("program.stop");
    expect(under("Tree")).toContain("tree.filter");
    expect(under("Tree")).toContain("tree.view");
    expect(under("Panes")).toContain("pane.left");
    expect(under("Details")?.every((name) => name.startsWith("details."))).toBe(true);
  });

  it("gathers an action's keys with the areas each runs it in", () => {
    const down = action(EMPTY, "cursor.down");
    expect(down.places).toEqual(["tree", "details", "files"]);
    expect(down.keys).toEqual([
      { keys: "j", places: ["tree", "details", "files"] },
      { keys: "ArrowDown", places: ["tree", "details", "files"] },
    ]);
    expect(down.changed).toBe(false);
    expect(down.does).toBe("Move to the next row");
  });

  it("finds the areas an action works in where Adroit or the file binds it", () => {
    const down = action(file({ global: { "Ctrl+n": "cursor.down" } }), "cursor.down");
    expect(down.places).toEqual(["global", "tree", "details", "files"]);
    expect(down.keys).toContainEqual({ keys: "Ctrl+n", places: ["global"] });
  });

  it("marks an action changed when its keys are other than Adroit's own", () => {
    expect(action(file({ areas: { tree: { j: "none" } } }), "cursor.down").changed).toBe(true);
    expect(action(file({ areas: { tree: { j: "none" } } }), "cursor.up").changed).toBe(false);
  });

  it("says an action Adroit binds nowhere works everywhere and has no keys", () => {
    const unbound = action(file({ global: { "Ctrl+q g Tab": "none" } }), "tab.recent");
    expect(unbound.places).toEqual(["global"]);
    expect(unbound.keys).toEqual([]);
  });
});

describe("normalKeys", () => {
  it("reads typed keys as a binding matches them, one space between", () => {
    expect(normalKeys("  Ctrl+q   Ctrl+h ")).toBe("Ctrl+q h");
    expect(normalKeys("g g")).toBe("g g");
    expect(normalKeys("   ")).toBe("");
  });
});

describe("keyProblem", () => {
  it("takes keys with modifiers Adroit knows and keys it names", () => {
    for (const keys of ["Mod+b", "Ctrl+Shift+Tab", "Ctrl+q g >", "F1", "Mod++", "Space", "g g"])
      expect(keyProblem(keys)).toBeUndefined();
  });

  it("names the key it does not know", () => {
    expect(keyProblem("Ctrl+q Hyper+h")).toBe("Hyper+h is not a key Adroit knows");
    expect(keyProblem("Ctrl+Enterr")).toBe("Ctrl+Enterr is not a key Adroit knows");
    expect(keyProblem("Ctrl+")).toBe("Ctrl+ is not a key Adroit knows");
  });
});

describe("typesText", () => {
  it("is whether the keys begin with one held with nothing that is not a function key", () => {
    expect(typesText("j")).toBe(true);
    expect(typesText("Shift+Enter")).toBe(true);
    expect(typesText("g g")).toBe(true);
    expect(typesText("Ctrl+q h")).toBe(false);
    expect(typesText("Mod+j")).toBe(false);
    expect(typesText("F1")).toBe(false);
  });
});

describe("editing an area's bindings", () => {
  it("takes Adroit's keys away with none, and a file's own by forgetting them", () => {
    expect(unbind(EMPTY, "tree", "j").areas.tree).toEqual({ j: "none" });
    const own = file({ areas: { tree: { "Ctrl+n": "cursor.down" } } });
    expect(unbind(own, "tree", "Ctrl+n").areas.tree).toEqual({});
  });

  it("leaves to Adroit a binding it makes anyway", () => {
    const changed = file({ areas: { tree: { j: "cursor.up" } } });
    expect(rebind(changed, "tree", "j", "j", "cursor.down").areas.tree).toEqual({});
  });

  it("lets go of the old keys when a binding's keys change", () => {
    const moved = rebind(EMPTY, "tree", "j", "Ctrl+n", "cursor.down");
    expect(moved.areas.tree).toEqual({ j: "none", "Ctrl+n": "cursor.down" });
  });

  it("adds a binding when there was none", () => {
    expect(rebind(EMPTY, "content", undefined, "q", "tab.close").areas.content).toEqual({
      q: "tab.close",
    });
  });

  it("puts Adroit's binding back on reset", () => {
    expect(resetIn(file({ areas: { tree: { j: "none" } } }), "tree", "j").areas.tree).toEqual({});
  });

  it("keeps the edited file unchanged", () => {
    const before = file({ areas: { tree: { j: "none" } } });
    resetIn(before, "tree", "j");
    expect(before.areas.tree).toEqual({ j: "none" });
  });
});

describe("listedIn and removedIn", () => {
  it("lists what each key does in an area, Adroit's or the file's, and how it differs", () => {
    const changed = file({ areas: { tree: { j: "cursor.up", "Ctrl+n": "cursor.down" } } });
    const tree = listedIn(changed, "tree");
    expect(tree.find((one) => one.keys === "j")).toEqual({
      keys: "j",
      action: "cursor.up",
      was: "cursor.down",
    });
    expect(tree.find((one) => one.keys === "Ctrl+n")).toEqual({
      keys: "Ctrl+n",
      action: "cursor.down",
    });
    expect(tree.find((one) => one.keys === "k")).toEqual({
      keys: "k",
      action: "cursor.up",
      was: "cursor.up",
    });
  });

  it("lists Adroit's keys the file took away, with what they did", () => {
    const taken = file({ areas: { tree: { j: "none", Q: "none" } } });
    expect(removedIn(taken, "tree")).toEqual([{ keys: "j", action: "cursor.down" }]);
    expect(listedIn(taken, "tree").some((one) => one.keys === "j")).toBe(false);
  });
});

describe("editing an action's keys", () => {
  it("adds keys in each area chosen", () => {
    const added = addFor(EMPTY, "cursor.down", "Ctrl+n", ["tree", "files"]);
    expect(added.areas.tree).toEqual({ "Ctrl+n": "cursor.down" });
    expect(added.areas.files).toEqual({ "Ctrl+n": "cursor.down" });
  });

  it("takes keys away only where they run the action", () => {
    const both = file({ areas: { content: { j: "cursor.down" } } });
    const removed = removeFor(both, "cursor.down", "j", ["tree", "content", "editor"]);
    expect(removed.areas.tree).toEqual({ j: "none" });
    expect(removed.areas.content).toEqual({});
    expect(removed.areas.editor).toBeUndefined();
  });

  it("replaces keys, area by area", () => {
    const replaced = replaceFor(
      EMPTY,
      "cursor.down",
      { keys: "j", places: ["tree"] },
      { keys: "n", places: ["tree"] },
    );
    expect(replaced.areas.tree).toEqual({ j: "none", n: "cursor.down" });
  });

  it("resets an action to Adroit's keys, leaving the others", () => {
    const changed = file({
      global: { "Ctrl+n": "cursor.down" },
      areas: { tree: { j: "none", ArrowDown: "cursor.up", k: "none" } },
    });
    const reset = resetAction(changed, "cursor.down");
    expect(reset.global).toEqual({});
    expect(reset.areas.tree).toEqual({ k: "none" });
  });
});

describe("clashes", () => {
  it("names a binding of the same keys in the area", () => {
    expect(clashes(EMPTY, "tree", "k")).toEqual(["k is cursor.up"]);
  });

  it("names bindings the keys begin, or that begin them", () => {
    expect(clashes(EMPTY, "tree", "g")).toEqual(["g g is cursor.first"]);
    expect(clashes(EMPTY, "global", "Ctrl+q")).toContain("Ctrl+q s is pane.split_down");
  });

  it("names a global binding the area's own wins over", () => {
    expect(clashes(EMPTY, "tree", "Mod+b")).toEqual([
      "Mod+b is tree.toggle everywhere; this one wins in Tree",
    ]);
  });

  it("leaves out the binding being changed and keys taken away", () => {
    expect(clashes(EMPTY, "tree", "k", "k")).toEqual([]);
    expect(clashes(file({ areas: { tree: { k: "none" } } }), "tree", "k")).toEqual([]);
  });

  it("names the area when keys go in several, leaving out the action itself", () => {
    expect(clashesFor(EMPTY, "cursor.down", "k", ["tree", "content"])).toEqual([
      "Tree: k is cursor.up",
    ]);
    expect(clashesFor(EMPTY, "cursor.down", "j", ["tree"])).toEqual([]);
    expect(clashesFor(EMPTY, "cursor.up", "j", ["tree"], { keys: "k", places: ["tree"] })).toEqual([
      "j is cursor.down",
    ]);
  });
});
