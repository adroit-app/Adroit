import { describe, expect, it } from "vitest";
import { entryAction, revealLabel, rowEntries, swipeEntries } from "./row-menu.ts";

describe("what a tree row's menu offers", () => {
  it("opens, names, starts beside, puts to sleep and closes a session, in groups drawn apart", () => {
    expect(rowEntries({ kind: "session", name: "Fix the bug" })).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Rename", action: "session.rename", apart: true },
      { label: "Copy name", copy: "Fix the bug" },
      { label: "Move to folder…", action: "session.move" },
      { label: "New session here", start: true, apart: true },
      { label: "Terminal here", action: "terminal.new_tab" },
      { label: "Sleep", action: "program.stop", icon: "moon", mild: true, apart: true },
      { label: "Close", action: "session.close" },
    ]);
  });

  it("offers to move a session that is not closed", () => {
    const moves = (stage: "running" | "resting" | "closed") =>
      rowEntries({ kind: "session", name: "Fix the bug", stage }).some(
        (entry) => entryAction(entry) === "session.move",
      );
    expect([moves("running"), moves("resting"), moves("closed")]).toEqual([true, true, false]);
  });

  /** What the menu of a session offers below what starts beside it, with the action whose keys it shows. */
  const last = (stage: "running" | "resting" | "closed") => {
    const entries = rowEntries({
      kind: "session",
      name: "Fix the bug",
      stage,
      ...(stage === "closed" ? { acts: [{ label: "Delete this and older…", icon: "trash" }] } : {}),
    });
    return entries
      .slice(entries.findIndex((entry) => entry.label === "Terminal here") + 1)
      .map((entry) => [entry.label, entryAction(entry)]);
  };

  it("closes a session that rests, and deletes one closed, with the keys that put one to sleep", () => {
    expect(last("running")).toEqual([
      ["Sleep", "program.stop"],
      ["Close", "session.close"],
    ]);
    expect(last("resting")).toEqual([["Close", "program.stop"]]);
    expect(last("closed")).toEqual([
      ["Delete…", "program.stop"],
      ["Delete this and older…", undefined],
    ]);
  });

  it("names the keys that start in a tab, as it does", () => {
    expect(entryAction({ label: "New session here", start: true })).toBe("session.new_tab");
  });

  it("opens and copies a terminal, and starts beside it", () => {
    expect(rowEntries({ kind: "terminal", name: "zsh" })).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Copy name", copy: "zsh", apart: true },
      { label: "New session here", start: true, apart: true },
      { label: "Terminal here", action: "terminal.new_tab" },
    ]);
  });

  it("opens a file as it opens a session, and copies its path", () => {
    const entries = rowEntries({ kind: "file", name: "cart.ts", path: "/w/app/cart.ts" });
    expect(entries).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Copy path", copy: "/w/app/cart.ts", apart: true },
    ]);
  });

  it("opens a file in another editor where there are several", () => {
    const acts = [{ label: "Open in Helix", icon: "code" as const }];
    expect(rowEntries({ kind: "file", name: "cart.ts", path: "/w/cart.ts", acts })).toEqual([
      { label: "Open", open: "here" },
      { label: "Open in new tab", open: "tab" },
      { label: "Open in Helix", act: "Open in Helix", icon: "code" },
      { label: "Copy path", copy: "/w/cart.ts", apart: true },
    ]);
  });

  it("shows a file in the file manager beside copying its path", () => {
    const row = { kind: "file", name: "cart.ts", path: "/w/cart.ts" } as const;
    expect(rowEntries({ ...row, reveal: "Show in Finder" }).slice(-2)).toEqual([
      { label: "Copy path", copy: "/w/cart.ts", apart: true },
      { label: "Show in Finder", reveal: "/w/cart.ts" },
    ]);
  });

  it("folds a folder among the files, and opens it in no tab", () => {
    expect(
      rowEntries({
        kind: "directory",
        name: "docs",
        path: "/w/app/docs",
        open: false,
        reveal: "Open in Finder",
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Copy path", copy: "/w/app/docs" },
      { label: "Open in Finder", reveal: "/w/app/docs" },
    ]);
  });

  it("folds a folder, offers what the tree does and copies its path", () => {
    expect(
      rowEntries({
        kind: "worktree",
        name: "main",
        path: "/w/app",
        open: true,
        acts: [{ label: "Close all…", icon: "x" }],
      }),
    ).toEqual([
      { label: "Close all…", act: "Close all…", icon: "x" },
      { label: "Fold", fold: true, apart: true },
      { label: "Copy path", copy: "/w/app" },
    ]);
  });

  it("unfolds what is folded, and copies no path it does not have", () => {
    expect(
      rowEntries({
        kind: "environment",
        name: "linux",
        open: false,
        acts: [{ label: "Add a workspace…", icon: "folder-plus" }],
      }),
    ).toEqual([
      { label: "New scratch session", start: true },
      { label: "Add a workspace…", act: "Add a workspace…", icon: "folder-plus", apart: true },
      { label: "Unfold", fold: true, apart: true },
      { label: "Restart server…", action: "server.restart", apart: true },
      { label: "Restart terminal host…", action: "terminal_host.restart" },
    ]);
  });
});

describe("a heading's environments", () => {
  const offered = (environment: "only" | "default" | "other") =>
    rowEntries({ kind: "environment", name: "Work", environment }).flatMap((entry) =>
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
        reveal: "Reveal in Finder",
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Copy path", copy: "/w/app" },
      { label: "Reveal in Finder", reveal: "/w/app" },
    ]);
  });
});

describe("what the file manager is asked for", () => {
  it("opens a folder and shows a file where it lies, by the system's own name", () => {
    expect(revealLabel("Macintosh; Intel Mac OS X", true)).toBe("Open in Finder");
    expect(revealLabel("Macintosh; Intel Mac OS X", false)).toBe("Show in Finder");
    expect(revealLabel("Windows NT 10.0", false)).toBe("Show in File Explorer");
    expect(revealLabel("X11; Linux x86_64", true)).toBe("Open in File Manager");
  });
});

describe("what swiping a tree row offers", () => {
  it("puts to sleep or closes a session, closes one that rests, and deletes one closed", () => {
    const offered = (stage: "running" | "resting" | "closed") =>
      swipeEntries({ kind: "session", name: "Fix the bug", stage })?.map((entry) => entry.label);
    expect(offered("running")).toEqual(["Sleep", "Close"]);
    expect(offered("resting")).toEqual(["Close"]);
    expect(offered("closed")).toEqual(["Delete…"]);
  });

  it("stops a terminal while it runs", () => {
    expect(swipeEntries({ kind: "terminal", name: "zsh" })).toEqual([
      { label: "Stop", action: "program.stop" },
    ]);
    expect(swipeEntries({ kind: "terminal", name: "zsh", ended: true })).toEqual([]);
  });

  it("offers nothing on a row that only folds or opens a file", () => {
    for (const kind of [
      "environment",
      "workspace",
      "group",
      "archive",
      "worktree",
      "file",
      "directory",
    ] as const)
      expect(swipeEntries({ kind, name: "app" })).toBeUndefined();
  });
});
