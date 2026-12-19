import { describe, expect, it } from "vitest";
import { rowEntries } from "./row-menu.ts";

describe("what a tree row's menu offers", () => {
  it("opens, names, starts beside and stops a session, in groups drawn apart", () => {
    expect(rowEntries({ kind: "session", name: "Fix the bug", buttons: [] })).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Rename", action: "session.rename", apart: true },
      { label: "Copy name", copy: "Fix the bug" },
      { label: "New session here", start: true, apart: true },
      { label: "Shell here", action: "shell.open" },
      { label: "Neovim here", action: "neovim.open" },
      { label: "Stop", action: "session.stop", apart: true },
    ]);
  });

  it("forgets an ended session instead of stopping it, last and apart", () => {
    expect(
      rowEntries({ kind: "session", name: "Fix the bug", ended: true, buttons: [] }).slice(-1),
    ).toEqual([{ label: "Forget…", action: "session.forget", apart: true }]);
  });

  it("opens and copies a terminal, and starts beside it", () => {
    expect(rowEntries({ kind: "terminal", name: "zsh", buttons: [] })).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Copy name", copy: "zsh", apart: true },
      { label: "New session here", start: true, apart: true },
      { label: "Shell here", action: "shell.open" },
      { label: "Neovim here", action: "neovim.open" },
    ]);
  });

  it("folds a folder, offers its own buttons and copies its path", () => {
    expect(
      rowEntries({
        kind: "worktree",
        name: "main",
        path: "/w/app",
        open: true,
        buttons: ["Start a session here"],
      }),
    ).toEqual([
      { label: "Fold", fold: true },
      { label: "Start a session here", button: "Start a session here" },
      { label: "Copy path", copy: "/w/app" },
    ]);
  });

  it("unfolds what is folded, and copies no path it does not have", () => {
    expect(
      rowEntries({
        kind: "environment",
        name: "linux",
        open: false,
        buttons: ["Rename this machine"],
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Rename this machine", button: "Rename this machine" },
      { label: "Restart server…", action: "server.restart", apart: true },
      { label: "Restart terminal host…", action: "terminal_host.restart" },
    ]);
  });
});

describe("a heading's environments", () => {
  const offered = (environment: "only" | "default" | "other") =>
    rowEntries({ kind: "environment", name: "Work", environment, buttons: [] }).flatMap((entry) =>
      "environment" in entry ? [entry.environment] : [],
    );

  it("are added from any heading", () => {
    expect(offered("only")).toEqual(["add"]);
  });

  it("are renamed once there are several, and all but the default one taken away", () => {
    expect(offered("default")).toEqual(["add", "rename"]);
    expect(offered("other")).toEqual(["add", "rename", "remove", "delete"]);
  });
});

describe("a folder of the machine the app runs on", () => {
  it("is revealed in the system's file manager, named as the system names it", () => {
    expect(
      rowEntries({
        kind: "worktree",
        name: "main",
        path: "/w/app",
        open: false,
        buttons: [],
        reveal: "Reveal in Finder",
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Copy path", copy: "/w/app" },
      { label: "Reveal in Finder", reveal: "/w/app" },
    ]);
  });
});
