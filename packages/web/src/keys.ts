// The keys the page takes itself, bound as Adroit binds them: each sequence
// of keys runs a named action, in the area the keys are in or everywhere.

/** Where the keys are: the tree, the content, the details, or a text being written. */
export type Area = "tree" | "content" | "details" | "files" | "prompt" | "terminal";

export type Action =
  | "file.new"
  | "directory.new"
  | "file.mark"
  | "file.copy"
  | "file.move"
  | "file.paste"
  | "file.trash"
  | "keys.help"
  | "picker.open"
  | "tab.next"
  | "tab.prev"
  | `tab.${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "pane.rows"
  | "pane.columns"
  | "pane.close"
  | "pane.equalize"
  | "pane.exchange"
  | "pane.rotate"
  | "pane.only"
  | `pane.edge-${"left" | "right" | "up" | "down"}`
  | "window.left"
  | "window.right"
  | "window.up"
  | "window.down"
  | "window.next"
  | "window.prev"
  | "window.top"
  | "window.bottom"
  | "waiting.next"
  | "waiting.prev"
  | "session.new"
  | "session.rename"
  | "cursor.down"
  | "cursor.up"
  | "cursor.first"
  | "cursor.last"
  | "cursor.go"
  | "cursor.fold"
  | "prompt.write"
  | "prompt.leave";

type Bindings = Readonly<Record<string, Action>>;

const GLOBAL: Bindings = {
  F1: "keys.help",
  "Mod+p": "picker.open",
  "Ctrl+Tab": "tab.next",
  "Ctrl+Shift+Tab": "tab.prev",
  "Ctrl+q s": "pane.rows",
  "Ctrl+q v": "pane.columns",
  "Ctrl+q c": "pane.close",
  "Ctrl+q =": "pane.equalize",
  "Ctrl+q x": "pane.exchange",
  "Ctrl+q r": "pane.rotate",
  "Ctrl+q o": "pane.only",
  "Ctrl+q H": "pane.edge-left",
  "Ctrl+q J": "pane.edge-down",
  "Ctrl+q K": "pane.edge-up",
  "Ctrl+q L": "pane.edge-right",
  "Ctrl+q j": "window.down",
  "Ctrl+q k": "window.up",
  "Ctrl+q ArrowDown": "window.down",
  "Ctrl+q ArrowUp": "window.up",
  "Mod+1": "tab.1",
  "Mod+2": "tab.2",
  "Mod+3": "tab.3",
  "Mod+4": "tab.4",
  "Mod+5": "tab.5",
  "Mod+6": "tab.6",
  "Mod+7": "tab.7",
  "Mod+8": "tab.8",
  "Mod+9": "tab.9",
  "Ctrl+q h": "window.left",
  "Ctrl+q ArrowLeft": "window.left",
  "Ctrl+q l": "window.right",
  "Ctrl+q ArrowRight": "window.right",
  "Ctrl+q q": "window.next",
  "Ctrl+q Q": "window.prev",
  "Ctrl+q t": "window.top",
  "Ctrl+q b": "window.bottom",
  "Ctrl+q n": "session.new",
  "Mod+j": "waiting.next",
  "Mod+k": "waiting.prev",
};

const AREAS: Readonly<Record<Area, Bindings>> = {
  tree: {
    R: "session.rename",
    j: "cursor.down",
    ArrowDown: "cursor.down",
    k: "cursor.up",
    ArrowUp: "cursor.up",
    "g g": "cursor.first",
    G: "cursor.last",
    Enter: "cursor.go",
    o: "cursor.go",
    l: "cursor.go",
    h: "cursor.fold",
  },
  content: { i: "prompt.write", a: "prompt.write", R: "session.rename" },
  details: {},
  files: {
    N: "file.new",
    K: "directory.new",
    "-": "file.mark",
    C: "file.copy",
    M: "file.move",
    P: "file.paste",
    D: "file.trash",
  },
  prompt: { Escape: "prompt.leave" },
  terminal: {},
};

const AREA_NAMES: readonly Area[] = ["tree", "content", "details", "files", "prompt", "terminal"];

const MODIFIERS = new Set(["Control", "Meta", "Alt", "Shift", "AltGraph", "CapsLock", "OS"]);

export interface Pressed {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * The key pressed as a binding writes it: its modifiers, then its name.
 * Command on macOS, and Ctrl with Shift elsewhere, is `Mod`. After a prefix
 * held with Ctrl, a key held with Ctrl is the key alone, as after Vim's Ctrl-w.
 */
export function keyName(pressed: Pressed, mac: boolean, prefixed = false): string | undefined {
  if (MODIFIERS.has(pressed.key)) return undefined;
  if (pressed.key === "Tab" && pressed.ctrlKey && !pressed.metaKey && !pressed.altKey)
    return pressed.shiftKey ? "Ctrl+Shift+Tab" : "Ctrl+Tab";
  if (prefixed && pressed.ctrlKey && pressed.key !== "Tab")
    return keyName({ ...pressed, ctrlKey: false }, mac);
  const named = pressed.key === " " ? "Space" : pressed.key;
  const character = [...named].length === 1;
  const mod = mac ? pressed.metaKey : pressed.ctrlKey && pressed.shiftKey;
  const held: string[] = [];
  if (mod) held.push("Mod");
  else if (pressed.metaKey) held.push("Cmd");
  if (pressed.ctrlKey && !(mod && !mac)) held.push("Ctrl");
  if (pressed.altKey) held.push("Alt");
  if (pressed.shiftKey && !character && !(mod && !mac)) held.push("Shift");
  const digit = mod && /^Digit[0-9]$/.test(pressed.code ?? "") ? pressed.code?.slice(5) : undefined;
  const key = digit ?? (mod && !mac && character ? named.toLowerCase() : named);
  return [...held, key].join("+");
}

export interface Pressing {
  /** The action the keys so far ended in. */
  run?: Action;
  /** The keys so far, when they begin a binding and end none. */
  pending?: string;
}

/** The keys pressed one after another, read against Adroit's bindings. */
export class Keys {
  #typed: string[] = [];

  /** Whether the keys typed so far began with one held with Ctrl. */
  get prefixed(): boolean {
    return this.#typed[0]?.startsWith("Ctrl+") ?? false;
  }

  /** The keys typed so far, while they begin a binding. */
  get pending(): string | undefined {
    return this.#typed.length > 0 ? this.#typed.join(" ") : undefined;
  }

  press(key: string, area: Area): Pressing {
    const begun = this.#typed.length > 0;
    const read =
      begun && this.#typed[0]?.startsWith("Ctrl+") && key.startsWith("Ctrl+") && key !== "Ctrl+Tab"
        ? key.slice("Ctrl+".length)
        : key;
    const typed = [...this.#typed, read].join(" ");
    const tables = [AREAS[area], area === "prompt" ? held(GLOBAL) : GLOBAL];
    const run = tables.map((table) => table[typed]).find((action) => action !== undefined);
    if (run !== undefined) {
      this.#typed = [];
      return { run };
    }
    if (tables.some((table) => Object.keys(table).some((keys) => keys.startsWith(`${typed} `)))) {
      this.#typed.push(read);
      return { pending: typed };
    }
    this.#typed = [];
    return begun ? this.press(key, area) : {};
  }

  /** Forgets the keys typed so far. */
  reset(): void {
    this.#typed = [];
  }
}

/** Modified shortcuts and the key list stay available while text is being written. */
function held(bindings: Bindings): Bindings {
  return Object.fromEntries(
    Object.entries(bindings).filter(([keys]) => /^(Mod|Cmd|Ctrl)\+/.test(keys) || keys === "F1"),
  );
}

export interface Hint {
  keys: string;
  does: string;
}

const HINTS: Readonly<Record<Area, readonly Hint[]>> = {
  tree: [
    { keys: "j k", does: "move" },
    { keys: "l", does: "open" },
    { keys: "h", does: "fold" },
  ],
  content: [{ keys: "i", does: "write" }],
  details: [],
  files: [
    { keys: "N", does: "new file" },
    { keys: "K", does: "new directory" },
    { keys: "C M P", does: "copy, cut, paste" },
    { keys: "D", does: "trash" },
    { keys: "Esc", does: "unselect" },
  ],
  prompt: [{ keys: "Esc", does: "leave" }],
  terminal: [],
};

/**
 * What the foot of the page says the keys do where they are. A prompt is
 * sent with Command and Enter on macOS, and with Ctrl and Enter elsewhere,
 * as the composer takes it.
 */
export function hints(area: Area, mac = true): Hint[] {
  return [
    ...HINTS[area],
    ...(area === "prompt" ? [{ keys: mac ? "Cmd+Enter" : "Ctrl+Enter", does: "send" }] : []),
    { keys: "Ctrl+q h l", does: "move between panes" },
    { keys: "Mod+j", does: "next waiting" },
    { keys: "Mod+p", does: "find" },
  ];
}

const DOES: Readonly<Record<Action, string>> = {
  "file.new": "Create a file in the selected folder",
  "directory.new": "Create a directory in the selected folder",
  "file.mark": "Mark the selected file or directory, or unmark it",
  "file.copy": "Copy the marked or selected files, to paste them",
  "file.move": "Cut the marked or selected files, to move them where they are pasted",
  "file.paste": "Paste what was copied or cut into the selected folder",
  "file.trash": "Move the marked or selected files to the trash, after asking",
  "keys.help": "Show the key list",
  "picker.open": "Find a session or folder",
  "tab.next": "Show the next tab",
  "tab.prev": "Show the previous tab",
  "tab.1": "Show tab 1",
  "tab.2": "Show tab 2",
  "tab.3": "Show tab 3",
  "tab.4": "Show tab 4",
  "tab.5": "Show tab 5",
  "tab.6": "Show tab 6",
  "tab.7": "Show tab 7",
  "tab.8": "Show tab 8",
  "tab.9": "Show tab 9",
  "pane.rows": "Split the pane below",
  "pane.columns": "Split the pane to the right",
  "pane.close": "Close the pane",
  "pane.equalize": "Equalize split sizes",
  "pane.exchange": "Exchange panes",
  "pane.rotate": "Rotate panes",
  "pane.only": "Keep only this pane",
  "pane.edge-left": "Move pane to the left edge",
  "pane.edge-right": "Move pane to the right edge",
  "pane.edge-up": "Move pane to the top edge",
  "pane.edge-down": "Move pane to the bottom edge",
  "window.up": "Move to the pane above",
  "window.down": "Move to the pane below",
  "window.left": "Move to the pane to the left",
  "window.right": "Move to the pane to the right",
  "window.next": "Move to the next pane, going round",
  "window.prev": "Move to the previous pane, going round",
  "window.top": "Move to the first pane",
  "window.bottom": "Move to the last pane",
  "waiting.next": "Show the next session waiting on you",
  "waiting.prev": "Show the previous session waiting on you",
  "session.new": "Draft a new session",
  "session.rename": "rename",
  "cursor.down": "Move to the next row",
  "cursor.up": "Move to the previous row",
  "cursor.first": "Move to the first row",
  "cursor.last": "Move to the last row",
  "cursor.go": "Open the row, or fold or unfold it",
  "cursor.fold": "Fold the row, or go to the row it sits under",
  "prompt.write": "Write in the prompt",
  "prompt.leave": "Leave the prompt",
};

export interface Bound {
  /** Where it holds: everywhere, or an area. */
  area: "global" | Area;
  keys: string;
  does: string;
}

/** Every binding the page takes, where it holds and what it does. */
export function boundKeys(): Bound[] {
  const listed = (area: Bound["area"], bindings: Bindings) =>
    Object.entries(bindings).map(([keys, action]) => ({ area, keys, does: DOES[action] }));
  return [...listed("global", GLOBAL), ...AREA_NAMES.flatMap((area) => listed(area, AREAS[area]))];
}
