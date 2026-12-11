import { describe, expect, it } from "vitest";
import { isSettingsWindow, settingsWindowTitle } from "./settings-window.ts";

describe("isSettingsWindow", () => {
  it("is the desktop app's window labelled for the settings", () => {
    expect(isSettingsWindow("settings")).toBe(true);
  });

  it("is not a window on the machine's work", () => {
    expect(isSettingsWindow("main")).toBe(false);
    expect(isSettingsWindow("window-2")).toBe(false);
  });
});

describe("settingsWindowTitle", () => {
  it("names the settings and the machine they are of", () => {
    expect(settingsWindowTitle("studio")).toBe("Settings · studio");
  });
});
