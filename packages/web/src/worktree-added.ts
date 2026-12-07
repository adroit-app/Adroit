// What the extensions add about a session's worktree, in a tab of the
// details: watched while the tab is shown.

import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { addedAbout, type Subject, type WorkWatch } from "./work.ts";

/**
 * What the extensions add about the worktree at `path`, on `watch`; commands
 * run through `run`, and what they answer is shown by `show`.
 */
export function worktreeAdded(
  watch: () => WorkWatch,
  path: string,
  run: (subject: Subject, ...asked: Parameters<RunCommand>) => ReturnType<RunCommand>,
  show: ShowView,
): DetailView {
  const subject: Subject = { kind: "worktree", path };
  const added = addedView("Worktree", (...asked) => run(subject, ...asked), show, true);
  const empty = element(
    "p",
    { className: "note" },
    "No extension adds anything about this worktree",
  );
  const view = element("div", { className: "worktree-added" }, added.element, empty);
  // Drawn from every message, hidden or not, so that what is taken away
  // while the tab is hidden is not shown when it is shown again.
  let watching = false;
  return {
    element: view,
    show() {
      view.hidden = false;
      const work = watch();
      if (!watching) {
        watching = true;
        work.watch((seen) => {
          const about = addedAbout(seen, subject);
          added.update(about);
          empty.hidden = about.length > 0;
        });
      }
      work.look({ subjects: [subject], client: "web" });
    },
    hide() {
      view.hidden = true;
      watch().look({ subjects: [] });
    },
  };
}
