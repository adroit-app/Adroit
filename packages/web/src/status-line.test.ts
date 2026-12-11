import { describe, expect, it } from "vitest";
import { modeTip, statusLine } from "./status-line.ts";

describe("statusLine", () => {
  it("tells whoever shows it what the window last said", () => {
    const line = statusLine();
    const shown: (string | undefined)[] = [];
    line.follow((text) => shown.push(text));
    line.say("The terminal could not be opened: no shell");
    line.say("Copied /home/me/work");
    expect(shown).toEqual([
      undefined,
      "The terminal could not be opened: no shell",
      "Copied /home/me/work",
    ]);
  });

  it("gives one who comes later what was said before", () => {
    const line = statusLine();
    line.say("Copied /home/me/work");
    const shown: (string | undefined)[] = [];
    line.follow((text) => shown.push(text));
    expect(shown).toEqual(["Copied /home/me/work"]);
  });

  it("says a failure with why it failed", () => {
    const line = statusLine();
    line.failed("The session was not stopped", new Error("it has ended"));
    line.failed("The folder could not be shown", "refused");
    const shown: (string | undefined)[] = [];
    line.follow((text) => shown.push(text));
    expect(shown).toEqual(["The folder could not be shown: refused"]);
  });

  it("clears what it said", () => {
    const line = statusLine();
    const shown: (string | undefined)[] = [];
    line.follow((text) => shown.push(text));
    line.say("Copied /home/me/work");
    line.clear();
    expect(shown.at(-1)).toBeUndefined();
  });
});

describe("modeTip", () => {
  it("says what each mode the keys are in means", () => {
    expect(modeTip("NORMAL")).toContain("Ctrl+q");
    expect(modeTip("INSERT")).toContain("prompt");
    expect(modeTip("INSERT", true)).toContain("Cmd+Enter");
    expect(modeTip("INSERT", false)).toContain("Ctrl+Enter");
    expect(modeTip("TERMINAL")).toContain("terminal");
  });

  it("says a pending sequence waits for its next key", () => {
    expect(modeTip("Ctrl+q")).toContain("next key");
  });
});
