import { describe, expect, it } from "vitest";
import { inDesktopApp, inPhoneApp, keptIn, layoutKept } from "./app-shell.ts";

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

describe("inPhoneApp", () => {
  it("is the iOS app's window, and neither the desktop app's nor a browser", () => {
    expect(inPhoneApp({ __TAURI_INTERNALS__: {}, __ADROIT_MOBILE__: true })).toBe(true);
    expect(inPhoneApp({ __TAURI_INTERNALS__: {} })).toBe(false);
    expect(inPhoneApp({})).toBe(false);
  });
});

describe("keptIn", () => {
  it("names what keeps the page's own settings: a browser where a machine served it, else the app", () => {
    expect(keptIn("https:")).toBe("browser");
    expect(keptIn("http:")).toBe("browser");
    expect(keptIn("tauri:")).toBe("app");
  });
});

describe("layoutKept", () => {
  it("keeps the first window's layout from one start to the next", () => {
    expect(layoutKept("main")).toBe("local");
  });

  it("keeps a browser page's layout from one visit to the next", () => {
    expect(layoutKept(undefined)).toBe("local");
  });

  it("keeps another window's layout for as long as that window is open", () => {
    expect(layoutKept("window-2")).toBe("session");
  });
});
