// The files a session's worktree changed over the branch it goes back to, in
// the details, in short: each with its lines counted, and opened to its diff.

import { type BranchWatch, linesOf } from "./branch-watch.ts";
import { answers, changeName } from "./changes.ts";
import { DetailSection, type KeyedRow, openWords, type RowShown } from "./detail-rows.ts";
import type { DetailView } from "./details.ts";
import { diffLines } from "./diff-lines.ts";
import { element, type OpenWhere } from "./dom.ts";
import type { BranchFile, DiffLine, FileChange, Look, WorkWatch } from "./work.ts";

/** How many files are listed before the rest is asked for. */
const MOST = 8;

/** `read` opens the work stream the diffs are read on; `file` opens a file. */
export function changedView(
  branch: BranchWatch,
  read: () => WorkWatch,
  file: (path: string, where: OpenWhere) => void,
): DetailView & { close(): void } {
  const list = new DetailSection(null, MOST);
  const more = element(
    "p",
    { className: "detail-note", hidden: true },
    "More changed than listed.",
  );
  const panel = element("div", { className: "detail-panel changed nothing" }, list.element, more);
  const diffs = new Map<string, readonly DiffLine[] | string>();
  let diffing: WorkWatch | undefined;
  let opened: FileChange | undefined;
  let shown = false;
  let release: (() => void) | undefined;

  /** Follows the diff of the file opened last; the others stay as they were read. */
  const follow = () => {
    if (!opened && !diffing) return;
    if (!diffing) {
      diffing = read();
      diffing.watch(({ repository }) => {
        if (!opened || !answers(repository, branch.path, lookAt(opened))) return;
        const told = repository?.shown;
        if (told?.state === "diff")
          // The row names the file already.
          diffs.set(
            opened.path,
            told.lines.filter((line) => line.kind !== "file"),
          );
        else if (told?.state === "unreadable") diffs.set(opened.path, told.reason);
        else return;
        draw();
      });
    }
    diffing.look({
      repository: shown && opened ? { path: branch.path, look: lookAt(opened) } : undefined,
    });
  };

  const row = (one: BranchFile): KeyedRow => {
    const diff = diffs.get(one.path);
    const gone = one.status.includes("D");
    const { added = 0, removed = 0 } = one.lines ?? {};
    return {
      key: one.path,
      shown: {
        ...markOf(one),
        title: changeName(one),
        mono: true,
        end: [
          ...(added > 0 ? [{ text: `+${added}`, tone: "done" } as const] : []),
          ...(removed > 0 ? [{ text: `−${removed}`, tone: "fail" } as const] : []),
        ],
        acts: gone
          ? []
          : [
              {
                icon: "arrow-up-right",
                title: "Open the file",
                run: (_button, where) =>
                  file(`${branch.told?.root ?? branch.path}/${one.path}`, where),
              },
            ],
        opens: {
          content: JSON.stringify(diff ?? null),
          draw: () => [drawn(diff)],
          opened(on) {
            if (on) opened = { status: one.status, path: one.path, ...from(one) };
            else if (opened?.path === one.path) opened = undefined;
            follow();
          },
        },
      },
    };
  };

  const draw = () => {
    const files = branch.told?.files ?? [];
    const { added, removed } = linesOf(files);
    panel.classList.toggle("nothing", files.length === 0);
    panel.dataset.count = `${files.length}${branch.told?.truncated ? "+" : ""} ${files.length === 1 ? "file" : "files"}`;
    panel.dataset.added = String(added);
    panel.dataset.removed = String(removed);
    list.draw(files.map(row));
    more.hidden = !branch.told?.truncated;
  };
  const unsubscribe = branch.subscribe(draw);
  draw();
  return {
    element: panel,
    show() {
      shown = true;
      panel.hidden = false;
      release ??= branch.hold();
      follow();
      draw();
    },
    hide() {
      shown = false;
      panel.hidden = true;
      release?.();
      release = undefined;
      follow();
    },
    close() {
      unsubscribe();
      release?.();
    },
  };
}

const from = (one: FileChange) => (one.from === undefined ? {} : { from: one.from });

const lookAt = (change: FileChange): Look => ({ at: "branch_diff", change });

function markOf({ status }: FileChange): Pick<RowShown, "mark" | "tone"> {
  if (status === "??" || status.includes("A")) return { mark: "plus", tone: "done" };
  if (status.includes("D")) return { mark: "x", tone: "fail" };
  return { mark: "file-diff" };
}

function drawn(diff: readonly DiffLine[] | string | undefined): HTMLElement {
  if (diff === undefined) return openWords("Reading…");
  if (typeof diff === "string") return openWords(diff);
  return diff.length === 0 ? openWords("No lines to show.") : diffLines(diff);
}
