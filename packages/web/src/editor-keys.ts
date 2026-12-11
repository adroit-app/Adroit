// What a key press in an editor's input field is in Vim's key notation, as
// an editor provider is typed.

/** What a key press says of itself. */
export interface Press {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

const NAMED: Record<string, string> = {
  Enter: "CR",
  Escape: "Esc",
  Backspace: "BS",
  Tab: "Tab",
  Delete: "Del",
  Insert: "Insert",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  " ": "Space",
  "<": "lt",
};

const MODIFIERS = new Set(["Control", "Alt", "Meta", "Shift", "CapsLock", "Dead", "Process"]);

/**
 * The press in Vim's key notation, or `undefined` for a character typed
 * with no modifier but Shift, which arrives as text.
 */
export function keyNotation(press: Press): string | undefined {
  if (MODIFIERS.has(press.key)) return undefined;
  // The platform's paste, read from the clipboard by the page, not Neovim.
  if (press.metaKey && !press.ctrlKey && !press.altKey && press.key.toLowerCase() === "v")
    return undefined;
  const chord = press.ctrlKey || press.altKey || press.metaKey;
  const named = NAMED[press.key] ?? (/^F\d{1,2}$/.test(press.key) ? press.key : undefined);
  if (chord) {
    if (named === undefined && [...press.key].length !== 1) return undefined;
  } else if (named === undefined || press.key === " " || press.key === "<") {
    // Typed as text: a character, Shift or not, a space and a <.
    return undefined;
  }
  const mods =
    (press.ctrlKey ? "C-" : "") +
    (press.altKey ? "M-" : "") +
    (press.metaKey ? "D-" : "") +
    (press.shiftKey ? "S-" : "");
  return `<${mods}${named ?? press.key.toLowerCase()}>`;
}

/** `text` typed as it is: a `<` is not read as the start of a key's name. */
export function typedKeys(text: string): string {
  return text.replaceAll("<", "<lt>");
}
