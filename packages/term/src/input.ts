// Browser facts in felis's published InputJson format; the daemon encodes VT modes.

export interface BrowserKey {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  location: number;
  getModifierState?(name: string): boolean;
}

export function clipboardShortcut(event: BrowserKey, selection: boolean): boolean {
  return (
    event.metaKey ||
    (event.ctrlKey &&
      !event.altKey &&
      (/^v$/i.test(event.key) || (/^c$/i.test(event.key) && (event.shiftKey || selection))))
  );
}

const NAMED: Record<string, string> = {
  Enter: "enter",
  Tab: "tab",
  Escape: "escape",
  " ": "space",
  Backspace: "backspace",
  Insert: "insert",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "page_up",
  PageDown: "page_down",
  ArrowUp: "arrow_up",
  ArrowDown: "arrow_down",
  ArrowLeft: "arrow_left",
  ArrowRight: "arrow_right",
};

export function keyInput(event: BrowserKey, kind: "press" | "release" = "press") {
  if (event.isComposing || event.metaKey) return;
  const name = NAMED[event.key];
  const functionKey = /^F([1-9]|[12]\d|3[0-5])$/.exec(event.key);
  const character = [...event.key].length === 1;
  const altGraph = character && event.getModifierState?.("AltGraph") === true;
  const control = event.ctrlKey && !altGraph;
  const alt = event.altKey && !altGraph;
  const key = name
    ? { key: "named", named: { name } }
    : functionKey
      ? { key: "named", named: { name: "f", index: Number(functionKey[1]) } }
      : character
        ? { key: "character", text: event.key }
        : undefined;
  if (!key) return;
  const base =
    /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase() ?? /^Digit([0-9])$/.exec(event.code)?.[1];
  return {
    type: "key" as const,
    event: {
      key,
      text: character && !control && kind !== "release" ? event.key : null,
      mods: (control ? 1 : 0) | (event.shiftKey ? 2 : 0) | (alt ? 4 : 0),
      kind: kind === "release" ? "release" : event.repeat ? "repeat" : "press",
      location: (["standard", "left", "right", "numpad"] as const)[event.location] ?? "standard",
      ...(character && /^[A-Z]$/.test(event.key) ? { unshifted: event.key.toLowerCase() } : {}),
      ...(character && base ? { base_layout: base } : {}),
    },
  };
}

export function textInput(type: "key_bytes" | "paste", text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return { type, bytes: btoa(binary) };
}

/** Enter is a submission; releasing it, composition and pasted newlines are not. */
export function submits(input: unknown): boolean {
  if (input === null || typeof input !== "object") return false;
  const message = input as {
    type?: unknown;
    event?: { kind?: unknown; key?: { key?: unknown; named?: { name?: unknown } } };
  };
  return (
    message.type === "key" &&
    (message.event?.kind === "press" || message.event?.kind === "repeat") &&
    message.event.key?.key === "named" &&
    message.event.key.named?.name === "enter"
  );
}
