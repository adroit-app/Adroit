// The desktop app's settings in a window of their own: the page, without the
// tree and the details around it, showing the settings of the machine the
// window it was opened from is on.

import type { Invoke } from "@next-adroit/link/shell";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "./settings-window.css";

const LABEL = "settings";

/** Whether the app's window labelled `label` is the one the settings are in. */
export function isSettingsWindow(label: string): boolean {
  return label === LABEL;
}

export function settingsWindowTitle(machine: string): string {
  return `Settings · ${machine}`;
}

/**
 * Opens the settings window at `place`, an address of the page, or brings it
 * forward there when it is open.
 */
export function openSettingsWindow(shell: Invoke, place: string, machine: string): void {
  void shell("settings_open", { place, title: settingsWindowTitle(machine) }).catch(
    (error: unknown) => console.warn("The settings window could not be opened", error),
  );
}

/**
 * Lays the page out as the settings window, and moves it to each place the
 * app is asked to open it at, the first one too.
 */
export function beSettingsWindow(shell: Invoke, frame: HTMLElement): void {
  frame.classList.add("settings-window");
  // The menu's keys come before the page's: while any field records, the
  // menu has none. Read from the page, a field taken away gives them back.
  let recording = false;
  const follow = () => {
    const now = frame.querySelector(".recording") !== null;
    if (now === recording) return;
    recording = now;
    void shell("menu_recording", { recording }).catch((error: unknown) =>
      console.warn("The menu kept its keys while one was recorded", error),
    );
  };
  new MutationObserver(follow).observe(frame, {
    subtree: true,
    childList: true,
    attributeFilter: ["class"],
  });
  const go = (place: string) => {
    if (place !== "" && location.hash !== place) location.hash = place;
  };
  void getCurrentWebviewWindow()
    .listen<string>("settings-place", (event) => go(event.payload))
    .catch((error: unknown) => console.warn("The settings window cannot be moved", error));
  void shell<string>("settings_place")
    .then(go)
    .catch((error: unknown) => console.warn("The settings window has no place", error));
}

/** Shows `place` in the window on the machine's work last in front, and brings it forward. */
export function showInWork(shell: Invoke, place: string): void {
  void shell("settings_show", { place }).catch((error: unknown) =>
    console.warn("The window of the work could not show it", error),
  );
}

/** Moves this window of the work to each place the settings window hands it. */
export function takeShownPlaces(): void {
  void getCurrentWebviewWindow()
    .listen<string>("show-place", (event) => {
      location.hash = event.payload;
    })
    .catch((error: unknown) => console.warn("The settings cannot show things here", error));
}
