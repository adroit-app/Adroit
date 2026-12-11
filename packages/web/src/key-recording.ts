// Keys recorded as they are pressed, for a binding.

import { keyName, type Pressed } from "./keys.ts";

/**
 * The keys recorded so far, `recorded`, after `pressed`: Backspace with
 * neither Ctrl nor Alt nor Command takes the last back, and any other key
 * is added as a binding writes it. Undefined for a modifier on its own.
 */
export function recordPress(
  recorded: readonly string[],
  pressed: Pressed,
  mac: boolean,
): string[] | undefined {
  if (pressed.key === "Backspace" && !pressed.ctrlKey && !pressed.altKey && !pressed.metaKey)
    return recorded.slice(0, -1);
  const prefixed = recorded[0]?.startsWith("Ctrl+") ?? false;
  const name = keyName(pressed, mac, prefixed);
  return name === undefined ? undefined : [...recorded, name];
}
