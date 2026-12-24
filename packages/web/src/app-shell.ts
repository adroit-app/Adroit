// Whether the desktop app carries the page, and what that changes.

/**
 * Whether the page is in the desktop app, whose shell holds Adroit Link for
 * it, rather than in a browser, where it links itself.
 */
export function inDesktopApp(global: object): boolean {
  return "__TAURI_INTERNALS__" in global;
}

/** What keeps the page's own settings, by the protocol it was loaded over. */
export function keptIn(protocol: string): "browser" | "app" {
  return protocol === "http:" || protocol === "https:" ? "browser" : "app";
}

/**
 * Where the panes' layout of the window labelled `window` is kept: the first
 * window's, or a browser page's, beyond its close; another window's only
 * while it is open, so that windows do not write over each other's.
 */
export function layoutKept(window: string | undefined): "local" | "session" {
  return window === undefined || window === "main" ? "local" : "session";
}
