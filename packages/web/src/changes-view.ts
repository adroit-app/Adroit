// The repository a session works in, kept up to date on the `work` stream:
// the files being changed, a file's diff, and the history with each
// revision's files.

import {
  answers,
  back,
  changeName,
  commitMarks,
  inHistory,
  landedAt,
  markClass,
  type ViewLook,
} from "./changes.ts";
import { diffLines } from "./diff-lines.ts";
import { icon } from "./icons.ts";
import type { FileChange, Repository, WorkWatch } from "./work.ts";

export interface ChangesView {
  readonly element: HTMLElement;
  /** Shows the view and looks into the repository again. */
  show(): void;
  /** Shows the diff of `change`, one of what is being worked on. */
  open(change: FileChange): void;
  /** Hides the view and looks into nothing while it is hidden. */
  hide(): void;
}

/** The repository holding `path`, read through `watch` while it is shown. */
export function changesView(watch: WorkWatch, path: string): ChangesView {
  const element = document.createElement("aside");
  element.className = "changes";
  let look: ViewLook = { at: "files" };
  let read: Repository | undefined;
  watch.watch((work) => {
    if (work.repository === read) return;
    read = work.repository;
    draw();
  });
  const go = (next: ViewLook) => {
    look = next;
    watch.look({ repository: { path, look } });
    draw();
  };
  const button = (key: string, text: string, className: string, clicked: () => void) => {
    const made = Object.assign(document.createElement("button"), {
      type: "button",
      className,
      textContent: text,
    });
    made.dataset.key = key;
    made.addEventListener("click", clicked);
    return made;
  };
  const note = (text: string) =>
    Object.assign(document.createElement("p"), { className: "row note", textContent: text });
  const body = (): Node[] => {
    if (!answers(read, path, look) || read === undefined) return [note("Loading…")];
    const shown = read.shown;
    switch (shown.state) {
      // Not looked at from here.
      case "branch":
        return [];
      case "none":
        return [note("Not in a repository")];
      case "unreadable":
        return [note(shown.reason)];
      case "files": {
        const rev = look.at === "files" ? look.rev : undefined;
        const about: Node[] =
          rev !== undefined && read.revision !== undefined
            ? [
                Object.assign(document.createElement("pre"), {
                  className: "description",
                  textContent: `${read.revision.short}\n${read.revision.description}`,
                }),
              ]
            : [];
        if (shown.changes.length === 0) return [...about, note("No changes")];
        return [
          ...about,
          ...shown.changes.map((change) => {
            const row = button(`file:${changeName(change)}`, changeName(change), "row file", () =>
              go(rev === undefined ? { at: "diff", change } : { at: "diff", rev, change }),
            );
            row.prepend(
              Object.assign(document.createElement("span"), {
                className: "status",
                textContent: change.status.padEnd(2),
              }),
            );
            return row;
          }),
          ...(shown.truncated ? [note("More not shown")] : []),
        ];
      }
      case "diff": {
        if (shown.lines.length === 0) return [note("No changes")];
        return [diffLines(shown.lines)];
      }
      case "log": {
        const border = landedAt(shown.commits);
        return shown.commits.flatMap((commit, at) => {
          const row = button(
            `commit:${commit.id}`,
            "",
            commit.current ? "row commit current" : "row commit",
            () => go({ at: "files", rev: commit.id }),
          );
          const span = (className: string, text: string) =>
            Object.assign(document.createElement("span"), { className, textContent: text });
          const subject = span(
            commit.subject ? "commit-subject" : "commit-subject commit-none",
            commit.subject || "(no description)",
          );
          subject.prepend(
            ...commitMarks(commit).map((mark) => span(`commit-mark ${markClass(mark)}`, mark)),
          );
          row.append(span("commit-hash", commit.short), subject, span("commit-when", commit.when));
          return at === border ? [span("commit-border", "Already merged"), row] : [row];
        });
      }
    }
  };
  const draw = () => {
    const bar = document.createElement("div");
    bar.className = "bar";
    const previous = back(look);
    if (previous !== undefined) {
      const back = button("back", "", "icon-button", () => go(previous));
      back.title = "Back";
      back.append(icon("arrow-left", 14));
      bar.append(back);
    }
    const working = !inHistory(look);
    bar.append(
      button("changes", "Changes", working ? "tab on" : "tab", () => go({ at: "files" })),
      button("log", "Log", working ? "tab" : "tab on", () => go({ at: "log" })),
    );
    if (look.at === "diff")
      bar.append(
        Object.assign(document.createElement("span"), {
          className: "title",
          textContent: changeName(look.change),
        }),
      );
    const rows = document.createDocumentFragment();
    // Appended one by one: a history or a diff may hold more rows than a
    // call takes arguments.
    for (const row of body()) rows.append(row);
    const active = document.activeElement;
    const held = active instanceof HTMLElement && element.contains(active) ? active : undefined;
    element.replaceChildren(bar, rows);
    if (held === undefined) return;
    const drawn = [...element.querySelectorAll<HTMLElement>("button")];
    const again =
      drawn.find((one) => one.dataset.key === held.dataset.key) ??
      drawn.find((one) => one.classList.contains("row")) ??
      drawn[0];
    again?.focus({ focusVisible: true, preventScroll: true });
  };
  go(look);
  return {
    element,
    show() {
      element.hidden = false;
      go(look);
    },
    open(change) {
      look = { at: "diff", change };
      if (!element.hidden) go(look);
    },
    hide() {
      element.hidden = true;
      watch.look({ repository: undefined });
    },
  };
}
