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
  | "file.move"
  | "file.paste"
  | "file.trash"
  | "keys.help"
  | "tree.toggle"
  | "details.toggle"
  | `details.tab ${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "settings.open"
  | "about.open"
  | "shell.open"
  | "shell.open_tab"
  | "editor.save"
  | "session.stop"
  | "session.forget"
  | "session.resume"
  | "server.restart"
  | "terminal_host.restart"
  | "filter"
  | "picker.open"
  | "tab.next"
  | "tab.prev"
  | "tab.close"
  | "tab.last"
  | "tab.move_next"
  | "tab.move_prev"
  | "window.wider"
  | "window.narrower"
  | "window.taller"
  | "window.shorter"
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
  | "session.here"
  | "session.here_tab"
  | "session.rename"
  | "cursor.down"
  | "cursor.up"
  | "cursor.first"
  | "cursor.last"
  | "cursor.go"
  | "cursor.go_tab"
  | "cursor.fold"
  | "prompt.write"
  | "chat.read"
  | "prompt.leave"
  | "zoom.in"
  | "zoom.out"
  | "zoom.reset";

type Bindings = Readonly<Record<string, Action>>;

const GLOBAL: Bindings = {
  F1: "keys.help",
  "Mod+b": "tree.toggle",
  "Mod+d": "details.toggle",
  "Mod+,": "settings.open",
  "Mod+l": "session.here",
  "Mod+t": "shell.open",
  "Mod+Backspace": "session.stop",
  "Mod+o": "session.resume",
  "Mod+f": "filter",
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
  "Ctrl+q [": "chat.read",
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
  // A browser keeps Mod+t for its own tabs.
  "Ctrl+q T": "shell.open",
  // Where Mod holds Shift itself, no chord tells Mod+T from Mod+t; these come
  // first, as the keys named for the actions on every platform.
  "Ctrl+q g L": "session.here_tab",
  "Ctrl+q g T": "shell.open_tab",
  "Mod+L": "session.here_tab",
  "Mod+T": "shell.open_tab",
  "Mod+w": "tab.close",
  "Ctrl+q g Tab": "tab.last",
  "Ctrl+q g >": "tab.move_next",
  "Ctrl+q g <": "tab.move_prev",
  "Ctrl+q >": "window.wider",
  "Ctrl+q <": "window.narrower",
  "Ctrl+q +": "window.taller",
  "Ctrl+q -": "window.shorter",
  "Mod+j": "waiting.next",
  "Mod+k": "waiting.prev",
};

const AREAS: Readonly<Record<Area, Bindings>> = {
  tree: {
    F2: "session.rename",
    "/": "filter",
    j: "cursor.down",
    ArrowDown: "cursor.down",
    k: "cursor.up",
    ArrowUp: "cursor.up",
    "g g": "cursor.first",
    G: "cursor.last",
    Enter: "cursor.go",
    "Shift+Enter": "cursor.go_tab",
    o: "cursor.go",
    l: "cursor.go",
    h: "cursor.fold",
  },
  content: { i: "prompt.write", a: "prompt.write", F2: "session.rename", R: "session.rename" },
  details: {
    F2: "session.rename",
    "1": "details.tab 1",
    "2": "details.tab 2",
    "3": "details.tab 3",
    "4": "details.tab 4",
    "5": "details.tab 5",
    "6": "details.tab 6",
    "7": "details.tab 7",
    "8": "details.tab 8",
    "9": "details.tab 9",
  },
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
  if (area === "editor") {
    // Finding in the file is the editor's own.
    const { "Mod+f": _, ...kept } = held(global);
    return { ...kept, ...table(area) };
  }
  return { ...(area === "prompt" ? held(global) : global), ...table(area) };
}

// Actions that step through something, by what they step through: once a
// sequence runs one, its last key alone, or a sibling's, runs it again.
const STEPS: Partial<Record<Action, string>> = {
  "tab.next": "tab",
  "tab.prev": "tab",
  "tab.move_next": "tab",
  "tab.move_prev": "tab",
  "window.wider": "size",
  "window.narrower": "size",
  "window.taller": "size",
  "window.shorter": "size",
  "waiting.next": "waiting",
  "waiting.prev": "waiting",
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
      ([keys, action]) =>
        /^((Mod|Cmd|Ctrl)\+|F1( |$))/.test(keys) &&
        // Deleting with a modifier is the text's own, but for ending what it is written in.
        (action === "session.stop" ||
          !/^(Mod|Cmd|Ctrl|Alt)(\+\w+)*\+(Backspace|Delete)$/.test(keys)),
    ),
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
  "file.new": "Create a file in the selected folder",
  "directory.new": "Create a directory in the selected folder",
  "file.mark": "Mark the selected file or directory, or unmark it",
  "file.copy": "Copy the marked or selected files, to paste them",
  "file.move": "Cut the marked or selected files, to move them where they are pasted",
  "file.paste": "Paste what was copied or cut into the selected folder",
  "file.trash": "Move the marked or selected files to the trash, after asking",
  "keys.help": "Show the key list",
  "tree.toggle": "Show or hide the tree",
  "details.toggle": "Show or hide the details",
  "details.tab 1": "Show the details' first tab",
  "details.tab 2": "Show the details' second tab",
  "details.tab 3": "Show the details' third tab",
  "details.tab 4": "Show the details' fourth tab",
  "details.tab 5": "Show the details' fifth tab",
  "details.tab 6": "Show the details' sixth tab",
  "details.tab 7": "Show the details' seventh tab",
  "details.tab 8": "Show the details' eighth tab",
  "details.tab 9": "Show the details' ninth tab",
  "settings.open": "Open Settings",
  "about.open": "Open About in Settings",
  "shell.open":
    "Open a terminal in the folder selected or shown, in place of what the focused pane shows",
  "shell.open_tab": "Open a terminal in the folder selected or shown, in a tab of its own",
  "editor.save": "Save the file written in Monaco",
  "session.stop":
    "Stop the session, keeping its conversation, or forget one already stopped, after asking; end the terminal or editor, asking first when something runs or is not saved in it, where pressing it again says yes",
  "session.forget":
    "Forget the stopped session selected in the tree, or else the one shown, after asking; its agent keeps the conversation, for a new session to resume",
  "session.resume": "Choose a kept conversation to continue in a new session",
  "server.restart":
    "Restart the server of the machine selected in the tree, or else of the window, after asking; sessions and terminals go on",
  "terminal_host.restart":
    "Restart the terminal host of the machine selected in the tree, or else of the window, after asking, ending its terminals",
  filter: "Narrow the tree to what holds the words typed",
  "picker.open": "Find a session or folder",
  "tab.next": "Show the next tab",
  "tab.prev": "Show the previous tab",
  "tab.close": "Close the tab; what it shows keeps running",
  "tab.last": "Show the tab shown before this one",
  "tab.move_next": "Move the tab one place toward the last",
  "tab.move_prev": "Move the tab one place toward the first",
  "window.wider": "Make the focused window wider",
  "window.narrower": "Make the focused window narrower",
  "window.taller": "Make the focused window taller",
  "window.shorter": "Make the focused window shorter",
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
  "waiting.next": "Show the next session that needs you: asking, failed or finished",
  "waiting.prev": "Show the previous session that needs you: asking, failed or finished",
  "session.new": "Draft a new session",
  "session.here":
    "Draft a new session in the folder selected or shown, in place of what the focused pane shows",
  "session.here_tab": "Draft a new session in the folder selected or shown, in a tab of its own",
  "session.rename": "Rename the session",
  "cursor.down": "Move to the next row",
  "cursor.up": "Move to the previous row",
  "cursor.first": "Move to the first row",
  "cursor.last": "Move to the last row",
  "cursor.go": "Open the row in place of what is shown, or fold or unfold it",
  "cursor.go_tab": "Open the row in a tab of its own, or fold or unfold it",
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
