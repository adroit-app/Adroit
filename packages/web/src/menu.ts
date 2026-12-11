// The desktop app's menu bar, as the page sees it: an item chosen runs its
// action here as its key would, and the menu shows the keys the page binds.

import type { Invoke } from "@next-adroit/link/shell";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useKeys } from "./kept-keys.ts";
import { type Action, isAction } from "./keys.ts";
import { menuKeys } from "./menu-keys.ts";

/**
 * Runs each item chosen with `run`, and on macOS, where the menu holds the
 * Command chords, keeps the menu's keys those the page binds.
 */
export function followMenu(shell: Invoke, run: (action: Action) => void): void {
  void getCurrentWebviewWindow()
    .listen<string>("menu", (event) => {
      if (isAction(event.payload)) run(event.payload);
    })
    .catch((error: unknown) => console.warn("The menu cannot run the page's actions", error));
  if (!/Mac/.test(navigator.userAgent)) return;
  const tell = () =>
    void shell("menu_keys", { keys: menuKeys() }).catch((error: unknown) =>
      console.warn("The menu was not told the keys", error),
    );
  tell();
  // A keys.toml kept in another window, the settings' among them.
  addEventListener("storage", (event) => {
    if (event.key !== null && !event.key.startsWith("adroit.keys")) return;
    useKeys();
    tell();
  });
}
