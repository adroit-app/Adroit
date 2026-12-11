// Which app, if any, carries the page. Both apps are Tauri's, so its
// internals alone do not tell them apart: the iOS app marks its window.

/**
 * Whether the page is in the desktop app, whose shell holds Adroit Link for
 * it, rather than in a browser or the iOS app, where it links itself.
 */
export function inDesktopApp(global: object): boolean {
  return "__TAURI_INTERNALS__" in global && !("__ADROIT_MOBILE__" in global);
}
