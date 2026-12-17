// The footer names the area receiving keys, or the focused editor's mode.
import type { Area } from "./keys.ts";

export interface FocusMode {
  name: string;
  kind: "normal" | "insert" | "visual" | "cmd";
}

export function focusMode(area: Area, editor?: string, chat = false): FocusMode {
  if (area === "prompt") {
    const name = editor === "cmdline" ? "COMMAND" : (editor ?? "insert").toUpperCase();
    const kind =
      name === "INSERT"
        ? "insert"
        : name === "NORMAL"
          ? "normal"
          : name === "VISUAL" || name === "REPLACE"
            ? "visual"
            : "cmd";
    return { name, kind };
  }
  const name = area === "content" ? (chat ? "CHAT" : "NORMAL") : area.toUpperCase();
  return { name, kind: area === "terminal" ? "insert" : "normal" };
}

export function insideChat(active: HTMLElement | undefined): boolean {
  let node: Node | undefined = active;
  while (node) {
    if (node instanceof Element && node.closest("adroit-chat")) return true;
    const root = node.getRootNode();
    node = root instanceof ShadowRoot ? root.host : undefined;
  }
  return false;
}
