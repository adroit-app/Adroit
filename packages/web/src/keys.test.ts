import { describe, expect, it } from "vitest";
import { boundKeys, hints, Keys, keyName } from "./keys.ts";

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
      does: "Show the key list",
    });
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

  it("names a key held with Ctrl after the prefix as the key alone, Shift and all", () => {
    expect(keyName(press("Q", { ctrl: true, shift: true }), false, true)).toBe("Q");
    expect(keyName(press("h", { ctrl: true }), true, true)).toBe("h");
    expect(keyName(press("j", { meta: true }), true, true)).toBe("Mod+j");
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
    expect(tree).toContainEqual({ keys: "Mod+j", does: "next waiting" });
    expect(hints("prompt")).toContainEqual({ keys: "Esc", does: "leave" });
    expect(hints("prompt", true)).toContainEqual({ keys: "Cmd+Enter", does: "send" });
    expect(hints("prompt", false)).toContainEqual({ keys: "Ctrl+Enter", does: "send" });
    expect(hints("content")).toContainEqual({ keys: "i", does: "write" });
    expect(hints("files")).toContainEqual({ keys: "Esc", does: "unselect" });
  });
});

it("renames the selected session with R outside text input", () => {
  const keys = new Keys();
  expect(keys.press("R", "tree").run).toBe("session.rename");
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
