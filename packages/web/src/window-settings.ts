// What the Window settings keep for every machine: how large the desktop
// app's windows draw everything, and whether a session that comes to wait is
// told of while the window is elsewhere.

import { getCurrentWebview } from "@tauri-apps/api/webview";

export const ZOOM_LEVELS: readonly number[] = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75];

const ZOOM = "adroit.zoom";
const NOTIFY = "adroit.notify-waiting";

/** The zoom `stored` keeps: one of the levels, or actual size. */
export function zoomLevel(stored: string | null): number {
  const level = Number(stored);
  return ZOOM_LEVELS.includes(level) ? level : 1;
}

/** The level a step in or out of `now` goes to, staying at either end. */
export function zoomStep(now: number, step: 1 | -1): number {
  const next =
    step > 0
      ? ZOOM_LEVELS.find((level) => level > now + 1e-9)
      : ZOOM_LEVELS.findLast((level) => level < now - 1e-9);
  return next ?? now;
}

export function zoomLabel(level: number): string {
  return `${Math.round(level * 100)}%`;
}

/** Whether a session that comes to wait is told of, as `stored` keeps it. */
export function notifyWaiting(stored: string | null): boolean {
  return stored !== "off";
}

export function keptZoom(): number {
  return zoomLevel(localStorage.getItem(ZOOM));
}

export function keepZoom(level: number): void {
  if (level === 1) localStorage.removeItem(ZOOM);
  else localStorage.setItem(ZOOM, String(level));
}

export function keptNotify(): boolean {
  return notifyWaiting(localStorage.getItem(NOTIFY));
}

export function keepNotify(on: boolean): void {
  if (on) localStorage.removeItem(NOTIFY);
  else localStorage.setItem(NOTIFY, "off");
}

/** The level the desktop app's window is zoomed to now. */
let zoomed = 1;

/** Zooms the desktop app's window to `level`, which steps and Actual Size go from. */
export function zoomTo(level: number): void {
  zoomed = level;
  void getCurrentWebview()
    .setZoom(level)
    .catch((error: unknown) => console.warn("The window could not be zoomed", error));
}

/**
 * Zooms the desktop app's window to the kept zoom, and again whenever
 * another window keeps another, so a change applies at once.
 */
export function followKeptZoom(): void {
  zoomTo(keptZoom());
  addEventListener("storage", (event) => {
    if (event.key === ZOOM || event.key === null) zoomTo(keptZoom());
  });
}

/** Zooms the window a level in or out, or back to the kept zoom. */
export function zoomBy(step: 1 | -1 | 0): void {
  zoomTo(step === 0 ? keptZoom() : zoomStep(zoomed, step));
}
