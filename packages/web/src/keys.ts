// The keys the page takes itself, bound as Adroit binds them: each sequence
// of keys runs a named action, in the area the keys are in or everywhere.

import { parse, TomlError } from "smol-toml";

/** Where the keys are: the tree, the content, the details, or a text being written. */
export type Area = "tree" | "content" | "details" | "files" | "prompt" | "editor" | "terminal";

export type Action =
  | "file.new"
  | "directory.new"
  | "file.mark"
  | "file.copy"
  | "file.cut"
  | "file.paste"
  | "file.trash"
  | "keys.open"
  | "tree.toggle"
  | "details.toggle"
  | "details.tab_next"
  | "details.tab_prev"
  | `details.tab_${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "settings.open"
  | "about.open"
  | "terminal.new"
  | "terminal.new_tab"
  | "editor.save"
  | "program.stop"
  | "session.close"
  | "session.forget"
  | "server.restart"
  | "terminal_host.restart"
  | "tree.filter"
  | "tree.view"
  | "picker.open"
  | "tab.next"
  | "tab.prev"
  | "tab.close"
  | "tab.recent"
  | "tab.move_next"
  | "tab.move_prev"
  | "pane.wider"
  | "pane.narrower"
  | "pane.taller"
  | "pane.shorter"
  | `tab.${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "pane.split_down"
  | "pane.split_right"
  | "pane.close"
  | "pane.equalize"
  | "pane.exchange"
  | "pane.rotate"
  | "pane.close_others"
  | `pane.move_${"left" | "right" | "up" | "down"}`
  | "pane.left"
  | "pane.right"
  | "pane.up"
  | "pane.down"
  | "pane.next"
  | "pane.prev"
  | "pane.first"
  | "pane.last"
  | "session.next_waiting"
  | "session.prev_waiting"
  | "session.scratch"
  | "session.scratch_tab"
  | "session.new"
  | "session.new_tab"
  | "session.rename"
  | "session.move"
  | "cursor.down"
  | "cursor.up"
  | "cursor.first"
  | "cursor.last"
  | "cursor.open"
  | "cursor.open_tab"
  | "cursor.fold"
  | "prompt.write"
  | "chat.read"
  | "prompt.leave"
  | "zoom.in"
  | "zoom.out"
  | "zoom.reset";

type Bindings = Readonly<Record<string, Action>>;

const GLOBAL: Bindings = {
  F1: "keys.open",
  "Mod+b": "tree.toggle",
  "Mod+d": "details.toggle",
  "Mod+,": "settings.open",
  "Mod+p": "picker.open",
  "Mod+j": "session.next_waiting",
  "Mod+k": "session.prev_waiting",
  // A browser keeps Mod with n, t and w for its own windows and tabs, so each
  // has the same letter after Ctrl+q g.
  "Mod+n": "session.scratch",
  "Ctrl+q g n": "session.scratch",
  "Mod+t": "terminal.new",
  "Ctrl+q g t": "terminal.new",
  "Mod+w": "tab.close",
  "Ctrl+q g w": "tab.close",
  // Where Mod holds Shift itself, no chord tells Mod+N from Mod+n; these come
  // first, as the keys named for the actions on every platform.
  "Ctrl+q g N": "session.scratch_tab",
  "Ctrl+q g T": "terminal.new_tab",
  "Mod+N": "session.scratch_tab",
  "Mod+T": "terminal.new_tab",
  "Mod+]": "tab.next",
  "Mod+[": "tab.prev",
  "Ctrl+Tab": "tab.next",
  "Ctrl+Shift+Tab": "tab.prev",
  "Mod+1": "tab.1",
  "Mod+2": "tab.2",
  "Mod+3": "tab.3",
  "Mod+4": "tab.4",
  "Mod+5": "tab.5",
  "Mod+6": "tab.6",
  "Mod+7": "tab.7",
  "Mod+8": "tab.8",
  "Mod+9": "tab.9",
  "Ctrl+q g Tab": "tab.recent",
  "Ctrl+q g >": "tab.move_next",
  "Ctrl+q g <": "tab.move_prev",
  "Ctrl+q h": "pane.left",
  "Ctrl+q ArrowLeft": "pane.left",
  "Ctrl+q j": "pane.down",
  "Ctrl+q ArrowDown": "pane.down",
  "Ctrl+q k": "pane.up",
  "Ctrl+q ArrowUp": "pane.up",
  "Ctrl+q l": "pane.right",
  "Ctrl+q ArrowRight": "pane.right",
  "Ctrl+q q": "pane.next",
  "Ctrl+q Q": "pane.prev",
  "Ctrl+q t": "pane.first",
  "Ctrl+q b": "pane.last",
  "Ctrl+q H": "pane.move_left",
  "Ctrl+q J": "pane.move_down",
  "Ctrl+q K": "pane.move_up",
  "Ctrl+q L": "pane.move_right",
  "Ctrl+q s": "pane.split_down",
  "Ctrl+q v": "pane.split_right",
  "Ctrl+q c": "pane.close",
  "Ctrl+q C": "program.stop",
  "Ctrl+q o": "pane.close_others",
  "Ctrl+q >": "pane.wider",
  "Ctrl+q <": "pane.narrower",
  "Ctrl+q +": "pane.taller",
  "Ctrl+q -": "pane.shorter",
  "Ctrl+q =": "pane.equalize",
  "Ctrl+q x": "pane.exchange",
  "Ctrl+q r": "pane.rotate",
};

const DETAILS: Bindings = {
  j: "cursor.down",
  ArrowDown: "cursor.down",
  k: "cursor.up",
  ArrowUp: "cursor.up",
  "g g": "cursor.first",
  G: "cursor.last",
  l: "details.tab_next",
  ArrowRight: "details.tab_next",
  h: "details.tab_prev",
  ArrowLeft: "details.tab_prev",
  "Shift+Enter": "cursor.open_tab",
  "1": "details.tab_1",
  "2": "details.tab_2",
  "3": "details.tab_3",
  "4": "details.tab_4",
  "5": "details.tab_5",
  "6": "details.tab_6",
  "7": "details.tab_7",
  "8": "details.tab_8",
  "9": "details.tab_9",
};

const AREAS: Readonly<Record<Area, Bindings>> = {
  tree: {
    j: "cursor.down",
    ArrowDown: "cursor.down",
    k: "cursor.up",
    ArrowUp: "cursor.up",
    "g g": "cursor.first",
    G: "cursor.last",
    l: "cursor.open",
    ArrowRight: "cursor.open",
    Enter: "cursor.open",
    "Shift+Enter": "cursor.open_tab",
    h: "cursor.fold",
    ArrowLeft: "cursor.fold",
    "/": "tree.filter",
    t: "tree.view",
    R: "session.rename",
  },
  content: {
    i: "prompt.write",
    I: "prompt.write",
    a: "prompt.write",
    A: "prompt.write",
    o: "prompt.write",
    O: "prompt.write",
    R: "session.rename",
  },
  details: { R: "session.rename", ...DETAILS },
  files: {
    ...DETAILS,
    N: "file.new",
    K: "directory.new",
    "-": "file.mark",
    C: "file.copy",
    M: "file.cut",
    P: "file.paste",
    D: "file.trash",
  },
  prompt: { Escape: "prompt.leave" },
  editor: { "Mod+s": "editor.save", Escape: "prompt.leave" },
  terminal: {},
};

export const AREA_NAMES: readonly Area[] = [
  "tree",
  "content",
  "details",
  "files",
  "prompt",
  "editor",
  "terminal",
];

/** Adroit's own bindings everywhere, or in `area`, before any `keys.toml`. */
export function ownBindings(area: "global" | Area): Bindings {
  return area === "global" ? GLOBAL : AREAS[area];
}

/** Bindings a `keys.toml` changes: keys to an action, or `none` to take them away. */
type Changes = Readonly<Record<string, Action | "none">>;

/** What a `keys.toml` changes, the global table and the areas'. */
export interface KeyFile {
  global: Changes;
  areas: Partial<Record<Area, Changes>>;
}

let changing: KeyFile | undefined;

/** Puts `file`'s changes over Adroit's bindings; none puts Adroit's back. */
export function useKeyFile(file: KeyFile | undefined): void {
  changing = file;
}

function changesTo(area: "global" | Area): Changes | undefined {
  return area === "global" ? changing?.global : changing?.areas[area];
}

function table(area: "global" | Area): Changes {
  const own = area === "global" ? GLOBAL : AREAS[area];
  const changes = changesTo(area);
  return changes === undefined ? own : { ...own, ...changes };
}

/** What each key does in `area`, its own bindings over the global ones. */
export function boundAt(area: Area): Readonly<Record<string, Action | "none">> {
  return boundIn(area);
}

// The area's own bindings over the global ones, so that its none hides one.
function boundIn(area: Area): Changes {
  const global = table("global");
  const writes = area === "prompt" || area === "editor";
  return { ...(writes ? held(global) : global), ...table(area) };
}

// Actions that step through something, by what they step through: once a
// sequence runs one, its last key alone, or a sibling's, runs it again.
const STEPS: Partial<Record<Action, string>> = {
  "tab.next": "tab",
  "tab.prev": "tab",
  "tab.move_next": "tab",
  "tab.move_prev": "tab",
  "pane.wider": "size",
  "pane.narrower": "size",
  "pane.taller": "size",
  "pane.shorter": "size",
  "session.next_waiting": "waiting",
  "session.prev_waiting": "waiting",
};

/** After a prefix held with Ctrl, a key held with Ctrl is the key alone. */
function laterKey(first: string | undefined, key: string): string {
  return first?.startsWith("Ctrl+") && key.startsWith("Ctrl+") && key !== "Ctrl+Tab"
    ? key.slice("Ctrl+".length)
    : key;
}

/** `keys` as a binding is matched: each later key read as `laterKey` reads it. */
export function sequence(keys: string): string {
  const [first, ...later] = keys.split(" ");
  return [first, ...later.map((key) => laterKey(first, key))].join(" ");
}

/** Actions there were once: a `keys.toml` still naming one keeps its other bindings. */
const GONE: ReadonlySet<string> = new Set(["neovim.open"]);

/** The changes `text` makes, or what is wrong with it. */
export function keyFile(text: string): KeyFile | string {
  let read: Record<string, unknown>;
  try {
    read = parse(text);
  } catch (error) {
    if (error instanceof TomlError)
      return `line ${error.line}: ${error.message.split("\n")[0] ?? "not TOML"}`;
    return String(error);
  }
  const file: { global: Changes; areas: Partial<Record<Area, Changes>> } = {
    global: {},
    areas: {},
  };
  const areas: readonly ("global" | Area)[] = ["global", ...AREA_NAMES];
  for (const [name, entries] of Object.entries(read)) {
    const area = areas.find((one) => one === name);
    if (area === undefined) return `[${name}] is not an area; the areas are ${areas.join(", ")}`;
    if (
      typeof entries !== "object" ||
      entries === null ||
      Array.isArray(entries) ||
      entries instanceof Date
    )
      return `${name} is not a table of keys`;
    const changes: Record<string, Action | "none"> = {};
    for (const [keys, action] of Object.entries(entries)) {
      if (typeof action !== "string") return `${keys} in [${name}] is bound to no action`;
      if (GONE.has(action)) continue;
      const known = action === "none" ? action : ACTIONS.find((one) => one === action);
      if (known === undefined) return `${action}, bound to ${keys} in [${name}], is not an action`;
      changes[sequence(keys)] = known;
    }
    if (area === "global") file.global = changes;
    else file.areas[area] = changes;
  }
  return file;
}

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
const PUNCTUATION: Readonly<Record<string, string>> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

export function keyName(pressed: Pressed, mac: boolean, prefixed = false): string | undefined {
  if (MODIFIERS.has(pressed.key)) return undefined;
  if (pressed.key === "Tab" && pressed.ctrlKey && !pressed.metaKey && !pressed.altKey)
    return pressed.shiftKey ? "Ctrl+Shift+Tab" : "Ctrl+Tab";
  if (prefixed && pressed.ctrlKey && pressed.key !== "Tab")
    return keyName(
      {
        key: pressed.key,
        code: pressed.code,
        ctrlKey: false,
        metaKey: pressed.metaKey,
        altKey: pressed.altKey,
        shiftKey: pressed.shiftKey,
      },
      mac,
    );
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
  // Off macOS Mod holds Shift, which turns a punctuation key into another.
  const punctuation = mod && !mac ? PUNCTUATION[pressed.code ?? ""] : undefined;
  // Browsers on macOS differ in whether a letter held with Command follows
  // Shift, and Caps Lock turns it; off macOS Mod holds Shift itself.
  const letter =
    mod && character
      ? mac && pressed.shiftKey
        ? named.toUpperCase()
        : named.toLowerCase()
      : undefined;
  const key = digit ?? punctuation ?? letter ?? named;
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
  #repeat?: { before: string; steps: string };

  /** Whether the keys typed so far began with one held with Ctrl. */
  get prefixed(): boolean {
    return this.#typed[0]?.startsWith("Ctrl+") ?? false;
  }

  /** The keys typed so far, while they begin a binding. */
  get pending(): string | undefined {
    return this.#typed.length > 0 ? this.#typed.join(" ") : undefined;
  }

  /** Whether the last key of a stepping sequence runs it again. */
  get repeating(): boolean {
    return this.#repeat !== undefined;
  }

  /** Whether `key` runs a step again rather than ending repeating. */
  continues(key: string, area: Area): boolean {
    return this.#again(key, boundIn(area)) !== undefined;
  }

  #again(key: string, bound: Changes): Action | undefined {
    if (this.#repeat === undefined) return undefined;
    // A key held with Ctrl repeats only as it is bound, so it is read as pressed.
    const again = `${this.#repeat.before} ${key}`;
    const run = Object.hasOwn(bound, again) ? bound[again] : undefined;
    return run !== undefined && run !== "none" && STEPS[run] === this.#repeat.steps
      ? run
      : undefined;
  }

  press(key: string, area: Area): Pressing {
    const bound = boundIn(area);
    const again = this.#again(key, bound);
    if (again !== undefined) return { run: again };
    this.#repeat = undefined;
    const begun = this.#typed.length > 0;
    const read = begun ? laterKey(this.#typed[0], key) : key;
    const typed = [...this.#typed, read].join(" ");
    const run = Object.hasOwn(bound, typed) ? bound[typed] : undefined;
    if (run !== undefined && run !== "none") {
      const steps = STEPS[run];
      if (steps !== undefined && begun) this.#repeat = { before: this.#typed.join(" "), steps };
      this.#typed = [];
      return { run };
    }
    const begins = ([keys, action]: [string, string]) =>
      action !== "none" && keys.startsWith(`${typed} `);
    if (Object.entries(bound).some(begins)) {
      this.#typed.push(read);
      return { pending: typed };
    }
    this.#typed = [];
    // Keys taken away do nothing, rather than being read again from the last.
    return begun && run === undefined ? this.press(key, area) : {};
  }

  /** Forgets the keys typed so far, and ends repeating. */
  reset(): void {
    this.#typed = [];
    this.#repeat = undefined;
  }

  /** Forgets the keys typed so far, still repeating. */
  forgetTyped(): void {
    this.#typed = [];
  }
}

/** Modified shortcuts and the key list stay available while text is being written. */
function held(bindings: Changes): Changes {
  return Object.fromEntries(
    Object.entries(bindings).filter(
      ([keys]) =>
        /^((Mod|Cmd|Ctrl)\+|F1( |$))/.test(keys) &&
        // Deleting with a modifier is the text's own.
        !/^(Mod|Cmd|Ctrl|Alt)(\+\w+)*\+(Backspace|Delete)$/.test(keys),
    ),
  );
}

export interface Hint {
  keys: string;
  does: string;
}

const DETAILS_HINTS: readonly Hint[] = [
  { keys: "j k", does: "move" },
  { keys: "h l", does: "switch tab" },
];

const HINTS: Readonly<Record<Area, readonly Hint[]>> = {
  tree: [
    { keys: "j k", does: "move" },
    { keys: "l", does: "open" },
    { keys: "h", does: "fold" },
  ],
  content: [{ keys: "i", does: "write" }],
  details: [...DETAILS_HINTS, { keys: "Enter", does: "open" }],
  files: [
    ...DETAILS_HINTS,
    { keys: "N", does: "new file" },
    { keys: "K", does: "new directory" },
    { keys: "C M P", does: "copy, cut, paste" },
    { keys: "D", does: "trash" },
    { keys: "Esc", does: "unselect" },
  ],
  prompt: [{ keys: "Esc", does: "leave" }],
  editor: [
    { keys: "Mod+s", does: "save" },
    { keys: "Esc", does: "leave" },
  ],
  terminal: [],
};

/**
 * What the foot of the page says the keys do where they are. A prompt is
 * sent with Command and Enter on macOS, and with Ctrl and Enter elsewhere,
 * as the composer takes it.
 */
/** The key a prompt sends with, as this computer's keyboard writes it. */
export function sendKey(mac: boolean): string {
  return mac ? "Cmd+Enter" : "Ctrl+Enter";
}

export function hints(area: Area, mac = true): Hint[] {
  return [
    ...HINTS[area],
    ...(area === "prompt" ? [{ keys: sendKey(mac), does: "send" }] : []),
    { keys: "Ctrl+q h l", does: "move between panes" },
    { keys: "F1", does: "all keys" },
    { keys: "Mod+p", does: "find" },
  ];
}

const DOES: Readonly<Record<Action, string>> = {
  "file.new": "Create a file in the selected directory",
  "directory.new": "Create a directory in the selected directory",
  "file.mark": "Mark the selected file or directory, or unmark it",
  "file.copy":
    "Copy the marked or selected files to the clipboard, to paste them here, on another machine or in another program",
  "file.cut": "Cut the marked or selected files, to move them where they are pasted",
  "file.paste": "Paste what was copied or cut, on any machine, into the selected directory",
  "file.trash": "Move the marked or selected files to the trash, after asking",
  "keys.open": "Show the key list",
  "tree.toggle": "Show or hide the tree",
  "details.toggle": "Show or hide the details",
  "details.tab_next": "Show the details' next tab",
  "details.tab_prev": "Show the details' previous tab",
  "details.tab_1": "Show the details' first tab",
  "details.tab_2": "Show the details' second tab",
  "details.tab_3": "Show the details' third tab",
  "details.tab_4": "Show the details' fourth tab",
  "details.tab_5": "Show the details' fifth tab",
  "details.tab_6": "Show the details' sixth tab",
  "details.tab_7": "Show the details' seventh tab",
  "details.tab_8": "Show the details' eighth tab",
  "details.tab_9": "Show the details' ninth tab",
  "settings.open": "Open Settings",
  "about.open": "Open About in Settings",
  "terminal.new":
    "Open a terminal in the directory selected or shown, in place of what the focused pane shows",
  "terminal.new_tab": "Open a terminal in the directory selected or shown, in a tab of its own",
  "editor.save": "Save the file written in Monaco",
  "program.stop":
    "Put the session to sleep, close one asleep or ended, or delete one closed, after asking; end the terminal or editor, asking first when something runs or is not saved in it, where pressing it again says yes",
  "session.close":
    "Close the session selected in the tree, or else the one shown, ending its agent; it goes to Archived, where it can be continued",
  "session.forget":
    "Delete the closed session selected in the tree, or else the one shown, after asking; its agent keeps the conversation, for a new session to resume",
  "server.restart":
    "Restart the server of the machine selected in the tree, or else of the window, after asking; sessions and terminals go on",
  "terminal_host.restart":
    "Restart the terminal host of the machine selected in the tree, or else of the window, after asking, ending its terminals",
  "tree.filter": "Narrow the tree to what holds the words typed",
  "tree.view": "Show the sessions as a list, or the tree again",
  "picker.open": "Go to a session, terminal, file, directory or action by name",
  "tab.next": "Show the next tab",
  "tab.prev": "Show the previous tab",
  "tab.close": "Close the tab; what it shows keeps running",
  "tab.recent": "Show the tab shown before this one",
  "tab.move_next": "Move the tab one place toward the last",
  "tab.move_prev": "Move the tab one place toward the first",
  "pane.wider": "Make the focused pane wider",
  "pane.narrower": "Make the focused pane narrower",
  "pane.taller": "Make the focused pane taller",
  "pane.shorter": "Make the focused pane shorter",
  "tab.1": "Show tab 1",
  "tab.2": "Show tab 2",
  "tab.3": "Show tab 3",
  "tab.4": "Show tab 4",
  "tab.5": "Show tab 5",
  "tab.6": "Show tab 6",
  "tab.7": "Show tab 7",
  "tab.8": "Show tab 8",
  "tab.9": "Show tab 9",
  "pane.split_down": "Split the pane below",
  "pane.split_right": "Split the pane to the right",
  "pane.close": "Close the pane",
  "pane.equalize": "Give the panes equal sizes",
  "pane.exchange": "Exchange panes",
  "pane.rotate": "Rotate panes",
  "pane.close_others": "Close the other panes",
  "pane.move_left": "Move the pane to the left edge",
  "pane.move_right": "Move the pane to the right edge",
  "pane.move_up": "Move the pane to the top edge",
  "pane.move_down": "Move the pane to the bottom edge",
  "pane.up": "Move to the pane above",
  "pane.down": "Move to the pane below",
  "pane.left": "Move to the pane to the left",
  "pane.right": "Move to the pane to the right",
  "pane.next": "Move to the next pane, going round",
  "pane.prev": "Move to the previous pane, going round",
  "pane.first": "Move to the first pane",
  "pane.last": "Move to the last pane",
  "session.next_waiting": "Show the next session that needs you: asking, failed or finished",
  "session.prev_waiting": "Show the previous session that needs you: asking, failed or finished",
  "session.scratch":
    "Draft a new scratch session, in no directory chosen, in place of what the focused pane shows",
  "session.scratch_tab": "Draft a new scratch session, in no directory chosen, in a tab of its own",
  "session.new":
    "Draft a new session in the directory selected or shown, in place of what the focused pane shows",
  "session.new_tab": "Draft a new session in the directory selected or shown, in a tab of its own",
  "session.rename": "Rename the session",
  "session.move":
    "Move the session selected in the tree, or else the one shown, to another folder with its conversation, after asking which",
  "cursor.down": "Move to the next row",
  "cursor.up": "Move to the previous row",
  "cursor.first": "Move to the first row",
  "cursor.last": "Move to the last row",
  "cursor.open": "Open the row in place of what is shown, or fold or unfold it",
  "cursor.open_tab": "Open the row in a tab of its own, or fold or unfold it",
  "cursor.fold": "Fold the row, or go to the row it sits under",
  "prompt.write": "Write in the prompt",
  "prompt.leave": "Leave the prompt",
  "chat.read": "Read the conversation",
  "zoom.in": "Draw the window larger",
  "zoom.out": "Draw the window smaller",
  "zoom.reset": "Draw the window at the zoom the settings keep",
};

export interface Bound {
  /** Where it holds: everywhere, or an area. */
  area: "global" | Area;
  keys: string;
  /** The action, as a `keys.toml` names it. */
  action: Action;
  does: string;
  /** Whether a `keys.toml` bound the keys so. */
  changed?: true;
}

/** Every binding the page takes, where it holds and what it does. */
export function boundKeys(): Bound[] {
  const listed = (area: Bound["area"]): Bound[] =>
    Object.entries(table(area)).flatMap(([keys, action]) =>
      action === "none"
        ? []
        : [
            {
              area,
              keys,
              action,
              does: DOES[action],
              ...(changesTo(area)?.[keys] === undefined ? {} : { changed: true as const }),
            },
          ],
    );
  return [...listed("global"), ...AREA_NAMES.flatMap(listed)];
}

/** The keys that run `action` wherever the focus is, when any do. */
export function keysOf(action: Action): string | undefined {
  return boundKeys().find((bound) => bound.area === "global" && bound.action === action)?.keys;
}

/** Whether `keys` can be told from other keys: beside macOS Mod holds Shift, so no letter follows it there. */
export function pressable(keys: string, mac: boolean): boolean {
  return mac || !keys.split(" ").some((key) => /^Mod\+[A-Z]$/.test(key));
}

/** Every action, in the order the key list tells them. */
export const ACTIONS = Object.keys(DOES).filter((one): one is Action => one in DOES);

/** What `action` does, in a sentence. */
export function does(action: Action): string {
  return DOES[action];
}

/** Whether `name` is an action the page has, as something else names one. */
export function isAction(name: string): name is Action {
  return Object.hasOwn(DOES, name);
}

/** The keys that run `action` with the focus in `area`: its own binding first, then one that holds anywhere. */
export function keysIn(action: Action, area: Area): string | undefined {
  const bound = boundKeys().filter((one) => one.action === action);
  return (bound.find((one) => one.area === area) ?? bound.find((one) => one.area === "global"))
    ?.keys;
}
