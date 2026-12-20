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
      expect(new Keys().press("F1", area)).toEqual({ run: "keys.help" });
    expect(boundKeys()).toContainEqual({
      area: "global",
      keys: "F1",
      action: "keys.help",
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
    expect(keys.press("Enter", "tree")).toEqual({ run: "cursor.go" });
    expect(keys.press("Shift+Enter", "tree")).toEqual({ run: "cursor.go_tab" });
    expect(keys.press("j", "content")).toEqual({});
    expect(keys.press("Ctrl+q", "content")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("h", "content")).toEqual({ run: "window.left" });
    expect(keys.press("Mod+j", "tree")).toEqual({ run: "waiting.next" });
  });

  it("reads a later key held with Ctrl as the key alone, as Vim's Ctrl-w does", () => {
    const keys = new Keys();

    keys.press("Ctrl+q", "tree");
    expect(keys.prefixed).toBe(true);
    expect(keys.pending).toBe("Ctrl+q");
    expect(keys.press("Ctrl+l", "tree")).toEqual({ run: "window.right" });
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
    expect(keys.press("Mod+j", "prompt")).toEqual({ run: "waiting.next" });
    expect(keys.press("Ctrl+q", "prompt")).toEqual({ pending: "Ctrl+q" });
    expect(keys.press("l", "prompt")).toEqual({ run: "window.right" });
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
    expect(keys.press("h", "terminal")).toEqual({ run: "window.left" });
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

it("renames the session with F2, left to the programs of a terminal", () => {
  const keys = new Keys();
  for (const area of ["tree", "content", "details"] as const)
    expect(keys.press("F2", area).run).toBe("session.rename");
  expect(keys.press("F2", "terminal").run).toBeUndefined();
  expect(keys.press("F2", "prompt").run).toBeUndefined();
  expect(keys.press("R", "content").run).toBe("session.rename");
  expect(keys.press("R", "prompt").run).toBeUndefined();
});

it("routes tab and split bindings without leaking them to terminal programs", () => {
  for (const area of ["content", "terminal", "prompt"] as const) {
    const keys = new Keys();
    expect(keys.press("Ctrl+Tab", area)).toEqual({ run: "tab.next" });
    expect(keys.press("Ctrl+Shift+Tab", area)).toEqual({ run: "tab.prev" });
    for (const [key, action] of [
      ["s", "pane.rows"],
      ["v", "pane.columns"],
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
    ["o", "pane.only"],
    ["H", "pane.edge-left"],
    ["J", "pane.edge-down"],
    ["K", "pane.edge-up"],
    ["L", "pane.edge-right"],
    ["j", "window.down"],
    ["k", "window.up"],
    ["ArrowDown", "window.down"],
    ["ArrowUp", "window.up"],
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

  it("leaves deleting with a modifier to the text being written, but for stopping", () => {
    used('[global]\n"Mod+Delete" = "tab.close"\n"Ctrl+Backspace" = "session.stop"\n');
    for (const area of ["prompt", "editor"] as const) {
      expect(new Keys().press("Mod+Delete", area)).toEqual({});
      expect(new Keys().press("Ctrl+Backspace", area)).toEqual({ run: "session.stop" });
    }
  });

  it("replaces, adds and takes away bindings area by area, the rest staying Adroit's", () => {
    used(`
# mine
[tree]
"Ctrl+n" = "cursor.down"
j = "none"

[global]
"Ctrl+q w" = "window.next"
`);
    expect(new Keys().press("Ctrl+n", "tree")).toEqual({ run: "cursor.down" });
    expect(new Keys().press("j", "tree")).toEqual({});
    expect(new Keys().press("k", "tree")).toEqual({ run: "cursor.up" });
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    expect(keys.press("w", "content")).toEqual({ run: "window.next" });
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
    used('[global]\n"z x" = "window.next"\n[terminal]\n"z x" = "none"\n');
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
    used('[global]\n"Ctrl+q Ctrl+x" = "keys.help"\n');
    const keys = new Keys();
    keys.press("Ctrl+q", "content");
    expect(keys.press("Ctrl+x", "content")).toEqual({ run: "keys.help" });
  });

  it("keeps a global sequence beginning with F1 while writing", () => {
    used('[global]\nF1 = "none"\n"F1 x" = "keys.help"\n');
    const keys = new Keys();
    keys.press("F1", "prompt");
    expect(keys.press("x", "prompt")).toEqual({ run: "keys.help" });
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

  it("shows the details' tab by its number in the details, as old keys.toml files name it", () => {
    expect(new Keys().press("3", "details")).toEqual({ run: "details.tab 3" });
    expect(new Keys().press("3", "tree")).toEqual({});
    const file = keyFile('[tree]\n"Ctrl+3" = "details.tab 3"\n');
    expect(typeof file).toBe("object");
  });
});

describe("sessions, terminals, editors and stopping", () => {
  it("drafts a session, opens a terminal and stops a session from every area, with no keys of the tree alone", () => {
    for (const area of ["tree", "content", "details", "files", "prompt", "terminal"] as const) {
      expect(new Keys().press("Mod+l", area)).toEqual({ run: "session.here" });
      expect(new Keys().press("Mod+t", area)).toEqual({ run: "shell.open" });
    }
    for (const area of AREA_NAMES)
      expect(new Keys().press("Mod+Backspace", area)).toEqual({ run: "session.stop" });
    for (const key of ["$", "e", "R", "X"]) expect(new Keys().press(key, "tree")).toEqual({});
  });

  it("starts in a tab of its own with Shift, or by keys that need no Command", () => {
    for (const area of AREA_NAMES) {
      expect(new Keys().press("Mod+L", area)).toEqual({ run: "session.here_tab" });
      expect(new Keys().press("Mod+T", area)).toEqual({ run: "shell.open_tab" });
      for (const [key, run] of [
        ["L", "session.here_tab"],
        ["T", "shell.open_tab"],
      ] as const) {
        const keys = new Keys();
        keys.press("Ctrl+q", area);
        keys.press("g", area);
        expect(keys.press(key, area)).toEqual({ run });
      }
    }
  });

  it("passes over an action there is no longer, keeping the file's other bindings", () => {
    expect(keyFile('[global]\n"Mod+g" = "neovim.open"\n"Mod+y" = "shell.open"\n')).toEqual({
      global: { "Mod+y": "shell.open" },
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
    expect(new Keys().press("Mod+t", "editor")).toEqual({ run: "shell.open" });
    expect(new Keys().press("Mod+f", "editor")).toEqual({});
    expect(new Keys().press("j", "editor")).toEqual({});
  });
});

describe("tabs and window sizes", () => {
  const sequence = (keys: Keys, ...pressed: string[]) =>
    pressed.map((key) => keys.press(key, "content"));

  it("closes, returns to and moves tabs, and resizes the focused window", () => {
    expect(new Keys().press("Mod+w", "prompt")).toEqual({ run: "tab.close" });
    expect(sequence(new Keys(), "Ctrl+q", "g", "Tab").at(-1)).toEqual({ run: "tab.last" });
    expect(sequence(new Keys(), "Ctrl+q", "g", ">").at(-1)).toEqual({ run: "tab.move_next" });
    expect(sequence(new Keys(), "Ctrl+q", "g", "<").at(-1)).toEqual({ run: "tab.move_prev" });
    expect(sequence(new Keys(), "Ctrl+q", ">").at(-1)).toEqual({ run: "window.wider" });
    expect(sequence(new Keys(), "Ctrl+q", "<").at(-1)).toEqual({ run: "window.narrower" });
    expect(sequence(new Keys(), "Ctrl+q", "+").at(-1)).toEqual({ run: "window.taller" });
    expect(sequence(new Keys(), "Ctrl+q", "-").at(-1)).toEqual({ run: "window.shorter" });
  });

  it("repeats a stepping action on its last key, or a sibling's, until another key", () => {
    const keys = new Keys();
    expect(sequence(keys, "Ctrl+q", ">", ">", "<", "+")).toEqual([
      { pending: "Ctrl+q" },
      { run: "window.wider" },
      { run: "window.wider" },
      { run: "window.narrower" },
      { run: "window.taller" },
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
    expect(keys.press(">", "content")).toEqual({ run: "window.wider" });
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

describe("filtering and resuming", () => {
  it("filters the tree and resumes a conversation from every area, with one key in the tree", () => {
    for (const area of ["tree", "content", "details", "files", "prompt", "terminal"] as const) {
      expect(new Keys().press("Mod+f", area)).toEqual({ run: "filter" });
      expect(new Keys().press("Mod+o", area)).toEqual({ run: "session.resume" });
    }
    expect(new Keys().press("/", "tree")).toEqual({ run: "filter" });
  });
});

describe("an action named from elsewhere", () => {
  it("is one when the page has it, and not otherwise", () => {
    expect(isAction("prompt.leave")).toBe(true);
    expect(isAction("window.next")).toBe(true);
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
    expect(keysIn("session.rename", "content")).toBe("F2");
    expect(keysIn("session.stop", "content")).toBe("Mod+Backspace");
    expect(keysIn("cursor.down", "content")).toBeUndefined();
  });
});
