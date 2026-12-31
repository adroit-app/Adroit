import { afterEach, describe, expect, it } from "vitest";
import {
  AREA_NAMES,
  boundKeys,
  hints,
  isAction,
  Keys,
  keyFile,
  keyName,
  keysIn,
  keysOf,
  pressable,
  sendKey,
  useKeyFile,
} from "./keys.ts";

const press = (
  key: string,
  held: Partial<Record<"ctrl" | "meta" | "alt" | "shift", boolean>> = {},
) => ({
  key,
  ctrlKey: held.ctrl ?? false,
  metaKey: held.meta ?? false,
  altKey: held.alt ?? false,
  shiftKey: held.shift ?? false,
});

describe("the key list", () => {
  it("opens from every area, including while writing or using a terminal", () => {
    for (const area of ["tree", "content", "details", "files", "prompt", "terminal"] as const)
      expect(new Keys().press("F1", area)).toEqual({ run: "keys.open" });
    expect(boundKeys()).toContainEqual({
      area: "global",
      keys: "F1",
      action: "keys.open",
      does: "Show the key list",
    });
  });

  it("says what each binding does as a sentence, not by the action's name", () => {
    for (const bound of boundKeys()) expect(bound.does, bound.action).toMatch(/^[A-Z]/);
  });
});

describe("file creation keys", () => {
  it("keeps the legacy named actions in the file tree and leaves typed text alone", () => {
    expect(new Keys().press("N", "files")).toEqual({ run: "file.new" });
    expect(new Keys().press("K", "files")).toEqual({ run: "directory.new" });
    expect(new Keys().press("D", "files")).toEqual({ run: "file.trash" });
    expect(new Keys().press("-", "files")).toEqual({ run: "file.mark" });
    expect(new Keys().press("N", "prompt")).toEqual({});
    expect(new Keys().press("K", "terminal")).toEqual({});
  });
});

describe("keyName", () => {
  it("names a key by its modifiers, then the key, as Adroit writes it", () => {
    expect(keyName(press("q", { ctrl: true }), true)).toBe("Ctrl+q");
    expect(keyName(press("j", { meta: true }), false)).toBe("Cmd+j");
    expect(keyName(press("Enter", { ctrl: true }), false)).toBe("Ctrl+Enter");
    expect(keyName(press("ArrowLeft", { alt: true }), false)).toBe("Alt+ArrowLeft");
  });

  it("lets a character carry its own case, and names Shift only beside a key that is none", () => {
    expect(keyName(press("G", { shift: true }), false)).toBe("G");
    expect(keyName(press("Tab", { shift: true }), false)).toBe("Shift+Tab");
    expect(keyName(press(" "), false)).toBe("Space");
  });

  it("names Mod as Command on macOS and as Ctrl with Shift elsewhere", () => {
    expect(keyName(press("j", { meta: true }), true)).toBe("Mod+j");
    expect(keyName(press("J", { ctrl: true, shift: true }), false)).toBe("Mod+j");
    expect(keyName(press("j", { ctrl: true }), false)).toBe("Ctrl+j");
    expect(keyName(press("j", { ctrl: true }), true)).toBe("Ctrl+j");
  });

  it("names a punctuation key held with Mod by the key, not what Shift makes of it", () => {
    const comma = { ...press("<", { ctrl: true, shift: true }), code: "Comma" };
    expect(keyName(comma, false)).toBe("Mod+,");
    expect(keyName({ ...press(",", { meta: true }), code: "Comma" }, true)).toBe("Mod+,");
  });

  it("names a key held with Ctrl after the prefix as the key alone, Shift and all", () => {
    expect(keyName(press("Q", { ctrl: true, shift: true }), false, true)).toBe("Q");
    expect(keyName(press("h", { ctrl: true }), true, true)).toBe("h");
    expect(keyName(press("j", { meta: true }), true, true)).toBe("Mod+j");
  });

  it("names a later key held with Ctrl from an event whose fields are on its prototype", () => {
    // A KeyboardEvent's fields are getters, which spreading an event leaves behind.
    class Event {
      get key() {
        return "h";
      }
      get code() {
        return "KeyH";
      }
      get ctrlKey() {
        return true;
      }
      get metaKey() {
        return false;
      }
      get altKey() {
        return false;
      }
      get shiftKey() {
        return false;
      }
    }
    expect(keyName(new Event(), true, true)).toBe("h");
  });

  it("names nothing for a modifier pressed alone", () => {
    expect(keyName(press("Control", { ctrl: true }), false)).toBeUndefined();
    expect(keyName(press("Shift", { shift: true }), false)).toBeUndefined();
  });
});

describe("Keys", () => {
  it("opens the command picker from every input area", () => {
    for (const area of ["tree", "content", "details", "prompt", "terminal"] as const)
      expect(new Keys().press("Mod+p", area)).toEqual({ run: "picker.open" });
  });
  it("runs the action a sequence ends in, in the area the keys are in or else globally", () => {
    const keys = new Keys();

    expect(keys.press("j", "tree")).toEqual({ run: "cursor.down" });
    expect(keys.press("Enter", "tree")).toEqual({ run: "cursor.open" });
    expect(keys.press("Shift+Enter", "tree")).toEqual({ run: "cursor.open_tab" });
    expect(keys.press("j", "content")).toEqual({});
    expect(keys.press("Ctrl+q", "content")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("h", "content")).toEqual({ run: "pane.left" });
    expect(keys.press("Mod+j", "tree")).toEqual({ run: "session.next_waiting" });
  });

  it("reads a later key held with Ctrl as the key alone, as Vim's Ctrl-w does", () => {
    const keys = new Keys();

    keys.press("Ctrl+q", "tree");
    expect(keys.prefixed).toBe(true);
    expect(keys.pending).toBe("Ctrl+q");
    expect(keys.press("Ctrl+l", "tree")).toEqual({ run: "pane.right" });
    expect(keys.prefixed).toBe(false);
    expect(keys.pending).toBeUndefined();
  });

  it("drops a sequence that ends in nothing, and takes the key that broke it afresh", () => {
    const keys = new Keys();

    keys.press("Ctrl+q", "tree");
    expect(keys.press("z", "tree")).toEqual({});
    keys.press("g", "tree");
    expect(keys.press("j", "tree")).toEqual({ run: "cursor.down" });
    keys.press("g", "tree");
    expect(keys.press("g", "tree")).toEqual({ run: "cursor.first" });
  });

  it("gives a text being written only the global keys held with Mod or the prefix, and Escape", () => {
    const keys = new Keys();

    expect(keys.press("j", "prompt")).toEqual({});
    expect(keys.press("i", "prompt")).toEqual({});
    expect(keys.press("Escape", "prompt")).toEqual({ run: "prompt.leave" });
    expect(keys.press("Mod+j", "prompt")).toEqual({ run: "session.next_waiting" });
    expect(keys.press("Ctrl+q", "prompt")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("l", "prompt")).toEqual({ run: "pane.right" });
  });
});

describe("hints", () => {
  it("keeps terminal keys with the program and shows only app pane guidance", () => {
    expect(hints("terminal").some((hint) => hint.does === "send" || hint.does === "leave")).toBe(
      false,
    );
    expect(hints("terminal")).toContainEqual({ keys: "Ctrl+q h l", does: "move between panes" });
    const keys = new Keys();
    expect(keys.press("Escape", "terminal")).toEqual({});
    expect(keys.press("i", "terminal")).toEqual({});
    expect(keys.press("Ctrl+q", "terminal")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("h", "terminal")).toEqual({ run: "pane.left" });
  });
  it("names the keys bound in the area the keys are in, with those that hold everywhere", () => {
    const tree = hints("tree");
    expect(tree).toContainEqual({ keys: "j k", does: "move" });
    expect(tree).toContainEqual({ keys: "F1", does: "all keys" });
    expect(hints("prompt")).toContainEqual({ keys: "Esc", does: "leave" });
    expect(hints("prompt", true)).toContainEqual({ keys: "Cmd+Enter", does: "send" });
    expect(hints("prompt", false)).toContainEqual({ keys: "Ctrl+Enter", does: "send" });
    expect(hints("content")).toContainEqual({ keys: "i", does: "write" });
    expect(hints("files")).toContainEqual({ keys: "Esc", does: "unselect" });
  });
});

describe("the details' keys", () => {
  for (const area of ["details", "files"] as const)
    it(`move through the rows and switch the tabs in the ${area}`, () => {
      for (const [keys, run] of [
        ["j", "cursor.down"],
        ["ArrowDown", "cursor.down"],
        ["k", "cursor.up"],
        ["ArrowUp", "cursor.up"],
        ["G", "cursor.last"],
        ["l", "details.tab_next"],
        ["ArrowRight", "details.tab_next"],
        ["h", "details.tab_prev"],
        ["ArrowLeft", "details.tab_prev"],
        ["3", "details.tab_3"],
        ["Shift+Enter", "cursor.open_tab"],
      ] as const)
        expect(new Keys().press(keys, area), keys).toEqual({ run });
      const keys = new Keys();
      keys.press("g", area);
      expect(keys.press("g", area)).toEqual({ run: "cursor.first" });
      expect(hints(area)).toContainEqual({ keys: "j k", does: "move" });
      expect(hints(area)).toContainEqual({ keys: "h l", does: "switch tab" });
    });
});

it("renames the session with R, left to what is typed in", () => {
  const keys = new Keys();
  for (const area of ["tree", "content", "details"] as const)
    expect(keys.press("R", area).run).toBe("session.rename");
  for (const area of ["terminal", "prompt", "editor"] as const)
    expect(keys.press("R", area).run).toBeUndefined();
});

it("writes in the prompt with each key Vim begins inserting with", () => {
  for (const key of ["i", "I", "a", "A", "o", "O"])
    expect(new Keys().press(key, "content")).toEqual({ run: "prompt.write" });
});

it("moves, opens and folds in the tree with the arrow keys as with Vim's", () => {
  for (const [arrow, letter] of [
    ["ArrowDown", "j"],
    ["ArrowUp", "k"],
    ["ArrowRight", "l"],
    ["ArrowLeft", "h"],
  ] as const) {
    const { run } = new Keys().press(letter, "tree");
    expect(run).toBeDefined();
    expect(new Keys().press(arrow, "tree")).toEqual({ run });
  }
});

it("routes tab and split bindings without leaking them to terminal programs", () => {
  for (const area of ["content", "terminal", "prompt"] as const) {
    const keys = new Keys();
    expect(keys.press("Ctrl+Tab", area)).toEqual({ run: "tab.next" });
    expect(keys.press("Ctrl+Shift+Tab", area)).toEqual({ run: "tab.prev" });
    expect(keys.press("Mod+]", area)).toEqual({ run: "tab.next" });
    expect(keys.press("Mod+[", area)).toEqual({ run: "tab.prev" });
    for (const [key, action] of [
      ["s", "pane.split_down"],
      ["v", "pane.split_right"],
      ["c", "pane.close"],
      ["=", "pane.equalize"],
    ] as const) {
      keys.press("Ctrl+q", area);
      expect(keys.press(key, area)).toEqual({ run: action });
    }
    for (let number = 1; number <= 9; number++)
      expect(keys.press(`Mod+${number}`, area)).toEqual({ run: `tab.${number}` });
  }
});

it("uses the physical digit for numbered tabs when Mod includes Shift", () => {
  expect(keyName({ ...press("!", { ctrl: true, shift: true }), code: "Digit1" }, false)).toBe(
    "Mod+1",
  );
});

it("tells a letter held with Command apart by Shift, whichever case the browser gives it", () => {
  for (const key of ["t", "T"]) {
    expect(keyName(press(key, { meta: true, shift: true }), true)).toBe("Mod+T");
    expect(keyName(press(key, { meta: true }), true)).toBe("Mod+t");
  }
});

it("keeps Control Shift Tab distinct from Mod on every platform", () => {
  for (const mac of [false, true])
    expect(keyName(press("Tab", { ctrl: true, shift: true }), mac)).toBe("Ctrl+Shift+Tab");
});

it("reserves pane rearrangement and vertical navigation even while typing in a terminal", () => {
  for (const [key, action] of [
    ["x", "pane.exchange"],
    ["r", "pane.rotate"],
    ["o", "pane.close_others"],
    ["H", "pane.move_left"],
    ["J", "pane.move_down"],
    ["K", "pane.move_up"],
    ["L", "pane.move_right"],
    ["j", "pane.down"],
    ["k", "pane.up"],
    ["ArrowDown", "pane.down"],
    ["ArrowUp", "pane.up"],
  ]) {
    const keys = new Keys();
    keys.press("Ctrl+q", "terminal");
    expect(keys.press(key as string, "terminal")).toEqual({ run: action });
  }
});

describe("keysOf", () => {
  afterEach(() => useKeyFile(undefined));

  it("names the keys an action is bound to everywhere", () => {
    expect(keysOf("tree.toggle")).toBe("Mod+b");
  });

  it("follows the keys a keys.toml binds instead", () => {
    const file = keyFile(`[global]\n"Mod+b" = "none"\n"Ctrl+q e" = "tree.toggle"\n`);
    if (typeof file === "string") throw new Error(file);
    useKeyFile(file);
    expect(keysOf("tree.toggle")).toBe("Ctrl+q e");
  });

  it("names nothing for an action bound only in an area", () => {
    expect(keysOf("cursor.down")).toBeUndefined();
  });
});

describe("keys.toml", () => {
  afterEach(() => useKeyFile(undefined));
  const used = (text: string) => {
    const file = keyFile(text);
    if (typeof file === "string") throw new Error(file);
    useKeyFile(file);
  };

  it("leaves deleting with a modifier to the text being written, whatever it is bound to", () => {
    used('[global]\n"Mod+Delete" = "tab.close"\n"Ctrl+Backspace" = "program.stop"\n');
    for (const area of ["prompt", "editor"] as const) {
      expect(new Keys().press("Mod+Delete", area)).toEqual({});
      expect(new Keys().press("Ctrl+Backspace", area)).toEqual({});
    }
    expect(new Keys().press("Ctrl+Backspace", "tree")).toEqual({ run: "program.stop" });
  });

  it("replaces, adds and takes away bindings area by area, the rest staying Adroit's", () => {
    used(`
# mine
[tree]
"Ctrl+n" = "cursor.down"
j = "none"

[global]
"Ctrl+q w" = "pane.next"
`);
    expect(new Keys().press("Ctrl+n", "tree")).toEqual({ run: "cursor.down" });
    expect(new Keys().press("j", "tree")).toEqual({});
    expect(new Keys().press("k", "tree")).toEqual({ run: "cursor.up" });
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    expect(keys.press("w", "content")).toEqual({ run: "pane.next" });
    expect(boundKeys()).toContainEqual({
      area: "tree",
      keys: "Ctrl+n",
      action: "cursor.down",
      does: "Move to the next row",
      changed: true,
    });
    expect(boundKeys().some((bound) => bound.area === "tree" && bound.keys === "j")).toBe(false);
  });

  it("lets an area take away a global binding there alone", () => {
    used('[files]\n"Mod+p" = "none"\n');
    expect(new Keys().press("Mod+p", "files")).toEqual({});
    expect(new Keys().press("Mod+p", "tree")).toEqual({ run: "picker.open" });
  });

  it("refuses a file naming an area or action Adroit does not have, or that is not TOML", () => {
    expect(keyFile('[console]\nx = "cursor.down"\n')).toMatch(/console/);
    expect(keyFile('[tree]\nx = "cursor.sideways"\n')).toMatch(/cursor\.sideways/);
    expect(keyFile("[tree]\nx = 1\n")).toMatch(/x/);
    expect(keyFile("[tree\n")).toMatch(/line 1/);
    expect(keyFile('tree = "cursor.down"\n')).toMatch(/tree/);
    expect(keyFile("tree = 2026-01-01\n")).toMatch(/tree/);
  });

  it("lets an area's none hide a global sequence there, its first key and all", () => {
    used('[global]\n"z x" = "pane.next"\n[terminal]\n"z x" = "none"\n');
    expect(new Keys().press("z", "terminal")).toEqual({});
    expect(new Keys().press("z", "tree")).toEqual({ pending: "z" });
  });

  it("does nothing for a sequence taken away, rather than reading its last key afresh", () => {
    used('[tree]\n"Ctrl+q j" = "none"\n');
    const keys = new Keys();
    expect(keys.press("Ctrl+q", "tree")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("j", "tree")).toEqual({});
  });

  it("reads a later key written with Ctrl after the prefix as the key alone, as it is pressed", () => {
    used('[global]\n"Ctrl+q Ctrl+x" = "keys.open"\n');
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    expect(keys.press("Ctrl+x", "content")).toEqual({ run: "keys.open" });
  });

  it("keeps a global sequence beginning with F1 while writing", () => {
    used('[global]\nF1 = "none"\n"F1 x" = "keys.open"\n');
    const keys = new Keys();
    keys.press("F1", "prompt");
    expect(keys.press("x", "prompt")).toEqual({ run: "keys.open" });
  });

  it("keeps Adroit's own bindings for an empty file", () => {
    used("");
    expect(boundKeys()).not.toContainEqual(expect.objectContaining({ changed: true }));
  });
});

describe("showing and putting away the page's parts", () => {
  it("shows or hides the tree and the details, and opens Settings, from every area", () => {
    for (const area of ["tree", "content", "details", "files", "prompt", "terminal"] as const) {
      expect(new Keys().press("Mod+b", area)).toEqual({ run: "tree.toggle" });
      expect(new Keys().press("Mod+d", area)).toEqual({ run: "details.toggle" });
      expect(new Keys().press("Mod+,", area)).toEqual({ run: "settings.open" });
    }
  });

  it("shows the details' tab by its number in the details", () => {
    expect(new Keys().press("3", "details")).toEqual({ run: "details.tab_3" });
    expect(new Keys().press("3", "tree")).toEqual({});
  });
});

describe("sessions, terminals, editors and stopping", () => {
  const after = (area: (typeof AREA_NAMES)[number], ...pressed: string[]) => {
    const keys = new Keys();
    return pressed.map((key) => keys.press(key, area)).at(-1);
  };

  it("drafts a scratch session and opens a terminal, in a tab of its own with Shift, from every area", () => {
    for (const area of AREA_NAMES)
      for (const [key, run] of [
        ["n", "session.scratch"],
        ["N", "session.scratch_tab"],
        ["t", "terminal.new"],
        ["T", "terminal.new_tab"],
      ] as const) {
        expect(after(area, `Mod+${key}`)).toEqual({ run });
        expect(after(area, "Ctrl+q", "g", key)).toEqual({ run });
      }
  });

  it("stops with the same keys in every area, and leaves deleting to text", () => {
    for (const area of AREA_NAMES) {
      expect(after(area, "Ctrl+q", "C")).toEqual({ run: "program.stop" });
      expect(after(area, "Mod+Backspace")).toEqual({});
    }
  });

  it("binds no keys of the tree alone to what it starts and stops", () => {
    for (const key of ["$", "e", "o", "X"]) expect(new Keys().press(key, "tree")).toEqual({});
  });

  it("passes over an action there is no longer, keeping the file's other bindings", () => {
    expect(keyFile('[global]\n"Mod+g" = "neovim.open"\n"Mod+y" = "terminal.new"\n')).toEqual({
      global: { "Mod+y": "terminal.new" },
      areas: {},
    });
  });

  it("gives the tree alone only the keys that move in it", () => {
    for (const key of ["D", "O"]) expect(new Keys().press(key, "tree")).toEqual({});
  });

  it("saves with keys that do nothing outside Adroit's own editor", () => {
    expect(new Keys().press("Mod+s", "editor")).toEqual({ run: "editor.save" });
    for (const area of ["tree", "content", "prompt"] as const)
      expect(new Keys().press("Mod+s", area)).toEqual({});
    expect(new Keys().press("Mod+t", "editor")).toEqual({ run: "terminal.new" });
    expect(new Keys().press("j", "editor")).toEqual({});
  });
});

describe("tabs and pane sizes", () => {
  const sequence = (keys: Keys, ...pressed: string[]) =>
    pressed.map((key) => keys.press(key, "content"));

  it("closes, returns to and moves tabs, and resizes the focused pane", () => {
    expect(new Keys().press("Mod+w", "prompt")).toEqual({ run: "tab.close" });
    expect(sequence(new Keys(), "Ctrl+q", "g", "w").at(-1)).toEqual({ run: "tab.close" });
    expect(sequence(new Keys(), "Ctrl+q", "g", "Tab").at(-1)).toEqual({ run: "tab.recent" });
    expect(sequence(new Keys(), "Ctrl+q", "g", ">").at(-1)).toEqual({ run: "tab.move_next" });
    expect(sequence(new Keys(), "Ctrl+q", "g", "<").at(-1)).toEqual({ run: "tab.move_prev" });
    expect(sequence(new Keys(), "Ctrl+q", ">").at(-1)).toEqual({ run: "pane.wider" });
    expect(sequence(new Keys(), "Ctrl+q", "<").at(-1)).toEqual({ run: "pane.narrower" });
    expect(sequence(new Keys(), "Ctrl+q", "+").at(-1)).toEqual({ run: "pane.taller" });
    expect(sequence(new Keys(), "Ctrl+q", "-").at(-1)).toEqual({ run: "pane.shorter" });
  });

  it("repeats a stepping action on its last key, or a sibling's, until another key", () => {
    const keys = new Keys();
    expect(sequence(keys, "Ctrl+q", ">", ">", "<", "+")).toEqual([
      { pending: "Ctrl+q" },
      { run: "pane.wider" },
      { run: "pane.wider" },
      { run: "pane.narrower" },
      { run: "pane.taller" },
    ]);
    expect(keys.repeating).toBe(true);
    expect(keys.press("i", "content")).toEqual({ run: "prompt.write" });
    expect(keys.repeating).toBe(false);
  });

  it("repeats a key held with Ctrl only as it is bound, and not a step through something else", () => {
    const keys = new Keys();
    sequence(keys, "Ctrl+q", "g", ">");
    expect(keys.press("Ctrl+q", "content")).toEqual({ pending: "Ctrl+q" });
    expect(keys.repeating).toBe(false);
    const sizing = new Keys();
    sequence(sizing, "Ctrl+q", ">");
    expect(sizing.press("j", "content")).toEqual({});
    expect(sizing.repeating).toBe(false);
  });
});

describe("forgetting the keys typed", () => {
  it("keeps repeating when only the keys typed so far are forgotten", () => {
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    keys.press(">", "content");
    keys.forgetTyped();
    expect(keys.press(">", "content")).toEqual({ run: "pane.wider" });
    keys.reset();
    expect(keys.repeating).toBe(false);
  });
});

describe("ending repeating before anything takes the key", () => {
  it("says whether a key continues repeating", () => {
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    keys.press("+", "content");
    expect(keys.continues("-", "content")).toBe(true);
    expect(keys.continues("Escape", "files")).toBe(false);
    expect(keys.continues("-", "files")).toBe(true);
    keys.reset();
    expect(keys.continues("-", "content")).toBe(false);
  });
});

describe("filtering", () => {
  it("filters the tree with a key of the tree alone", () => {
    expect(new Keys().press("/", "tree")).toEqual({ run: "tree.filter" });
    for (const area of AREA_NAMES) expect(new Keys().press("Mod+f", area)).toEqual({});
  });
  it("shows the sessions as a list, or the tree again, with a key of the tree alone", () => {
    expect(new Keys().press("t", "tree")).toEqual({ run: "tree.view" });
    for (const area of AREA_NAMES)
      if (area !== "tree") expect(new Keys().press("t", area)).toEqual({});
  });
});

describe("pressable", () => {
  it("is whether a chord can be told apart, as Mod holds Shift itself beside macOS", () => {
    expect(pressable("Mod+N", true)).toBe(true);
    expect(pressable("Mod+N", false)).toBe(false);
    for (const keys of ["Mod+n", "Mod+]", "Mod+Enter", "Ctrl+q g N", "R"])
      expect(pressable(keys, false), keys).toBe(true);
  });
});

describe("an action named from elsewhere", () => {
  it("is one when the page has it, and not otherwise", () => {
    expect(isAction("prompt.leave")).toBe(true);
    expect(isAction("pane.next")).toBe(true);
    expect(isAction("window.next")).toBe(false);
    expect(isAction("about.open")).toBe(true);
    expect(isAction("prompt.dance")).toBe(false);
    expect(isAction("toString")).toBe(false);
  });
});

describe("sendKey", () => {
  it("is the key a prompt sends with, as this computer's keyboard writes it", () => {
    expect(sendKey(true)).toBe("Cmd+Enter");
    expect(sendKey(false)).toBe("Ctrl+Enter");
    expect(hints("prompt", false)).toContainEqual({ keys: sendKey(false), does: "send" });
  });
});

describe("keysIn", () => {
  it("names the keys an action has where the focus is, the window's own before those of anywhere", () => {
    expect(keysIn("session.rename", "content")).toBe("R");
    expect(keysIn("program.stop", "content")).toBe("Ctrl+q C");
    expect(keysIn("cursor.down", "content")).toBeUndefined();
  });
});
