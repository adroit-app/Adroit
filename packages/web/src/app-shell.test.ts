import { describe, expect, it } from "vitest";
import { inDesktopApp } from "./app-shell.ts";

describe("inDesktopApp", () => {
  it("is the desktop app's window, whose shell holds the links", () => {
    expect(inDesktopApp({ __TAURI_INTERNALS__: {} })).toBe(true);
  });

  it("is not a browser", () => {
    expect(inDesktopApp({})).toBe(false);
  });

  it("is not the iOS app, where the page links to its machine itself", () => {
    expect(inDesktopApp({ __TAURI_INTERNALS__: {}, __ADROIT_MOBILE__: true })).toBe(false);
  });
});
