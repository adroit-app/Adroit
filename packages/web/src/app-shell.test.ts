import { describe, expect, it } from "vitest";
import { inDesktopApp, keptIn } from "./app-shell.ts";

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

describe("keptIn", () => {
  it("names what keeps the page's own settings: a browser where a machine served it, else the app", () => {
    expect(keptIn("https:")).toBe("browser");
    expect(keptIn("http:")).toBe("browser");
    expect(keptIn("tauri:")).toBe("app");
  });
});
