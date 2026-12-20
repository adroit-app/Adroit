// The task plan an agent keeps, in the details: whole, with its revisions,
// and in short, with what is under way and what comes next.

import "./timeline.css";
import { formatElapsed } from "@adroit-app/chat-core";
import {
  DetailRows,
  type KeyedRow,
  openFacts,
  openHeading,
  type RowShown,
  type Tone,
} from "./detail-rows.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import {
  ahead,
  type PlanWatch,
  type Progress,
  type Revision,
  type Status,
  type Tree,
  unfinished,
} from "./timeline.ts";
import { formatWhen } from "./when.ts";

const WORDS: Readonly<Record<Status, string>> = {
  pending: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  blocked: "Blocked",
};
const MARKS: Readonly<Record<Status, { mark: IconName; tone?: Tone }>> = {
  pending: { mark: "circle" },
  in_progress: { mark: "loader", tone: "run" },
  completed: { mark: "circle-check", tone: "done" },
  blocked: { mark: "alert-triangle", tone: "fail" },
};
/** The steps ahead named in short. */
const AHEAD = 4;

const percent = (share: number) => Math.round(share * 100);

function progress(value: Progress, title: string): HTMLElement {
  const bar = element("div", {
    className: "timeline-progress",
    role: "progressbar",
    ariaLabel: `${title} progress`,
    ariaValueMin: "0",
    ariaValueMax: "100",
    ariaValueNow: String(percent(value.completed)),
    ariaValueText: `${percent(value.completed)}% completed`,
  });
  for (const state of ["completed", "in_progress", "blocked", "pending"] as const) {
    const segment = element("span", {
      className: `timeline-progress-segment timeline-progress-${state}`,
      title: `${WORDS[state]}: ${percent(value[state])}%`,
    });
    segment.style.width = `${value[state] * 100}%`;
    bar.append(segment);
  }
  return bar;
}

const took = (tree: Tree, now: number) => formatElapsed((tree.ended_ms ?? now) - tree.started_ms);

const words = (text: string) => element("p", { className: "detail-clipped" }, text);

/** What the agent wrote of a task, its last word first. */
const said = ({ task }: Tree): string[] =>
  [task.note, task.description].flatMap((text) => (text?.trim() ? [text.trim()] : []));

function revision(one: Revision, now: number): HTMLElement {
  return element(
    "li",
    { className: "timeline-revision" },
    element(
      "div",
      { className: "timeline-revision-line" },
      element(
        "span",
        {},
        one.from === null
          ? `Added · ${WORDS[one.to]}`
          : one.from === one.to
            ? "Revised"
            : `${WORDS[one.from]} → ${WORDS[one.to]}`,
      ),
      ...(percent(one.before) === percent(one.after)
        ? []
        : [element("span", {}, `${percent(one.before)}% → ${percent(one.after)}%`)]),
      element(
        "time",
        {
          dateTime: new Date(one.at_ms).toISOString(),
          title: new Date(one.at_ms).toLocaleString(),
        },
        formatWhen(one.at_ms, now),
      ),
    ),
    ...(one.description ? [element("p", {}, one.description)] : []),
    ...(one.note ? [element("p", {}, one.note)] : []),
  );
}

function opened(tree: Tree): Node[] {
  const { note, description } = tree.task;
  return [
    ...(note?.trim() ? [openHeading("Result"), words(note.trim())] : []),
    ...(description?.trim() ? [openHeading("Purpose"), words(description.trim())] : []),
    openFacts(
      ["Weight", String(tree.task.weight)],
      ...(tree.children.length === 0
        ? []
        : [["Steps", `${tree.leaves_done} of ${tree.leaves} done`] as [string, string]]),
    ),
    ...(tree.history.length === 0
      ? []
      : [
          openHeading("Changes"),
          element(
            "ol",
            { className: "timeline-history" },
            ...[...tree.history].reverse().map((one) => revision(one, Date.now())),
          ),
        ]),
  ];
}

/** `extra` says how the row answers a press. */
function taskRow(tree: Tree, now: number, extra: Partial<RowShown>): RowShown {
  return {
    ...MARKS[tree.status],
    title: tree.task.title,
    two: true,
    says: said(tree)[0]?.replace(/\s+/g, " ") ?? null,
    end: tree.status === "pending" ? [] : [took(tree, now)],
    ...extra,
  };
}

const planRow =
  (now: number) =>
  (tree: Tree): KeyedRow => ({
    key: tree.task.id,
    shown: taskRow(tree, now, {
      opens: {
        content: JSON.stringify([tree.task, tree.status, tree.leaves_done, tree.history.length]),
        draw: () => opened(tree),
      },
      under: tree.children.map(planRow(now)),
      folded: tree.status === "completed",
    }),
  });

const counted = (tree: Tree) => `${tree.leaves_done} of ${tree.leaves}`;

/** One goal, kept from one drawing to the next. */
class Goal {
  readonly element = element("section", { className: "detail-section timeline-tree" });
  readonly #title = element("h4", {});
  readonly #facts = element("span", { className: "detail-count" });
  readonly #chevron = element("span", { className: "timeline-chevron" }, icon("chevron-down", 12));
  readonly #head = element(
    "button",
    { type: "button", className: "detail-head timeline-heading" },
    this.#chevron,
    this.#title,
    element("span", { className: "detail-spacer" }),
    this.#facts,
  );
  readonly #bar = element("div", {});
  readonly #said = element("div", { className: "timeline-goal-facts" });
  readonly #rows = new DetailRows();
  #tree: Tree;
  #open: boolean | undefined;

  constructor(tree: Tree) {
    this.#tree = tree;
    this.element.dataset.id = tree.task.id;
    this.element.append(this.#head, this.#bar, this.#said, this.#rows.element);
    this.#head.addEventListener("click", () => {
      this.#open = !this.#opened();
      this.draw(this.#tree, Date.now());
    });
  }

  #opened(): boolean {
    return this.#open ?? this.#tree.status !== "completed";
  }

  draw(tree: Tree, now: number): void {
    this.#tree = tree;
    const open = this.#opened();
    this.element.dataset.state = tree.status;
    this.#title.textContent = tree.task.title;
    this.#facts.textContent = `${counted(tree)} · ${took(tree, now)}`;
    this.#head.ariaExpanded = String(open);
    this.#bar.replaceChildren(progress(tree.progress, tree.task.title));
    this.#said.replaceChildren(...(open ? said(tree).reverse().map(words) : []));
    this.#rows.element.hidden = !open;
    if (open) this.#rows.draw(tree.children.map(planRow(now)));
  }
}

/** Follows `watch` while the view made of `panel` is shown, drawn each second for its clocks. */
function followed(
  watch: PlanWatch,
  panel: HTMLElement,
  draw: () => void,
): DetailView & { close(): void } {
  let release: (() => void) | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  const unsubscribe = watch.subscribe(() => {
    if (release) draw();
  });
  const stop = () => {
    release?.();
    release = undefined;
    clearInterval(clock);
    clock = undefined;
  };
  draw();
  return {
    element: panel,
    show() {
      panel.hidden = false;
      release ??= watch.closely();
      clock ??= setInterval(draw, 1000);
      draw();
    },
    hide() {
      panel.hidden = true;
      stop();
    },
    close() {
      unsubscribe();
      stop();
    },
  };
}

/** The whole plan, the goal set last first. */
export function timelineView(watch: PlanWatch): DetailView & { close(): void } {
  const list = element("div", { className: "timeline-list" });
  const problem = element("p", { className: "problem", role: "status", hidden: true });
  const panel = element("div", { className: "detail-panel timeline-panel" }, list, problem);
  const goals = new Map<string, Goal>();
  return followed(watch, panel, () => {
    const now = Date.now();
    const trees = [...watch.told.trees].reverse();
    const ids = new Set(trees.map((tree) => tree.task.id));
    for (const [id, goal] of goals) {
      if (ids.has(id)) continue;
      goal.element.remove();
      goals.delete(id);
    }
    trees.forEach((tree, at) => {
      const goal = goals.get(tree.task.id) ?? new Goal(tree);
      goals.set(tree.task.id, goal);
      goal.draw(tree, now);
      if (list.children[at] !== goal.element)
        list.insertBefore(goal.element, list.children[at] ?? null);
    });
    problem.hidden = watch.told.problem === null;
    problem.textContent = watch.told.problem;
  });
}

/** The goals not finished, in short; `more` shows the whole plan, where there is a place for it. */
export function tasksView(
  watch: PlanWatch,
  more: () => (() => void) | undefined,
): DetailView & { close(): void } {
  const panel = element("div", { className: "detail-panel tasks nothing" });
  const goals = new Map<string, { element: HTMLElement; bar: HTMLElement; rows: DetailRows }>();
  return followed(watch, panel, () => {
    const now = Date.now();
    const trees = unfinished(watch.told.trees);
    panel.classList.toggle("nothing", trees.length === 0);
    const [only] = trees;
    panel.dataset.count = trees.length === 1 && only ? counted(only) : String(trees.length);
    const ids = new Set(trees.map((tree) => tree.task.id));
    for (const id of goals.keys()) if (!ids.has(id)) goals.delete(id);
    const go = more();
    const press = go ? { press: go } : {};
    const drawn = trees.map((tree) => {
      let goal = goals.get(tree.task.id);
      if (!goal) {
        const bar = element("div", {});
        const rows = new DetailRows();
        const made = element("div", { className: "tasks-goal" }, bar, rows.element);
        goal = { element: made, bar, rows };
        goals.set(tree.task.id, goal);
      }
      const left = ahead(tree, AHEAD);
      goal.bar.replaceChildren(
        element("p", { className: "tasks-title", title: tree.task.title }, tree.task.title),
        progress(tree.progress, tree.task.title),
      );
      goal.rows.draw([
        ...left.next.map((one) => ({ key: one.task.id, shown: taskRow(one, now, press) })),
        ...rest("more", "circle", left.more, "to come", press),
        ...rest("done", "circle-check", left.done, "done", press, "done"),
      ]);
      return goal.element;
    });
    if (
      drawn.some((one, at) => panel.children[at] !== one) ||
      panel.children.length !== drawn.length
    )
      panel.replaceChildren(...drawn);
  });
}

/** A row for the steps not named: `count` of them, or no row for none. */
function rest(
  key: string,
  mark: IconName,
  count: number,
  how: string,
  press: Partial<RowShown>,
  tone?: Tone,
): KeyedRow[] {
  if (count === 0) return [];
  const title = `${count} ${key === "more" ? "more " : ""}${count === 1 ? "step" : "steps"} ${how}`;
  // No task has this key: an agent's own ids come without a space.
  return [
    { key: ` ${key}`, shown: { mark, title, quiet: true, ...(tone ? { tone } : {}), ...press } },
  ];
}
