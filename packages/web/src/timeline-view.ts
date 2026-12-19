// The task plan and its revisions, followed while its details tab is chosen.

import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { elapsed, type Progress, type Status, type Tree } from "./timeline.ts";

const WORDS: Readonly<Record<Status, string>> = {
  pending: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  blocked: "Blocked",
};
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

const said = ({ task }: Tree): HTMLElement[] =>
  [task.description, task.note].flatMap((text) => (text ? [element("p", {}, text)] : []));

export function timelineView(read: () => Promise<Tree[]>): DetailView & { close(): void } {
  const list = element("div", { className: "timeline-list" });
  const problem = element("p", { className: "problem", role: "status" });
  const panel = element("div", { className: "timeline-panel" }, list, problem);
  const expanded = new Map<string, boolean>();
  const taskDetails = new Map<string, boolean>();
  let clocks: { element: HTMLElement; tree: Tree }[] = [];
  let current: Tree[] = [];
  let signature = "";
  let active = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const task = (tree: Tree, depth: number): HTMLElement => {
    const row = element("div", { className: "timeline-task" });
    row.dataset.id = tree.task.id;
    row.style.marginLeft = `${Math.min(depth, 6) * 10}px`;
    const summary = element(
      "summary",
      {},
      element("span", { className: "timeline-chevron" }, icon("chevron-down", 12)),
      element("span", { className: "timeline-task-title" }, tree.task.title),
      element("span", { className: `timeline-state ${tree.status}` }, WORDS[tree.status]),
    );
    summary.dataset.timelineFocus = `task:${tree.task.id}`;
    const details = element("details", { open: taskDetails.get(tree.task.id) ?? false }, summary);
    details.addEventListener("toggle", () => {
      if (details.isConnected) taskDetails.set(tree.task.id, details.open);
    });
    const facts = element("div", { className: "timeline-task-facts" });
    facts.append(
      ...said(tree),
      element(
        "p",
        { className: "note" },
        `Weight ${tree.task.weight} · ${tree.leaves_done} / ${tree.leaves} steps complete`,
      ),
    );
    const history = element("ol", { className: "timeline-history" });
    for (const revision of [...tree.history].reverse()) {
      const item = element(
        "li",
        { className: "timeline-revision" },
        element(
          "time",
          { dateTime: new Date(revision.at_ms).toISOString() },
          new Date(revision.at_ms).toLocaleString(),
        ),
        element(
          "div",
          {},
          `${revision.from === null ? "Added" : WORDS[revision.from]} → ${WORDS[revision.to]}`,
        ),
        element("div", {}, `${percent(revision.before)}% → ${percent(revision.after)}%`),
      );
      if (revision.description)
        item.append(element("p", {}, `Description: ${revision.description}`));
      if (revision.note) item.append(element("p", {}, `Note: ${revision.note}`));
      history.append(item);
    }
    facts.append(history);
    details.append(facts);
    row.append(details);
    row.append(progress(tree.progress, tree.task.title));
    return row;
  };

  const rows = (tree: Tree, depth: number): HTMLElement[] => [
    task(tree, depth),
    ...tree.children.flatMap((child) => rows(child, depth + 1)),
  ];
  const render = () => {
    const focused =
      document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
        ? document.activeElement.dataset.timelineFocus
        : undefined;
    clocks = [];
    const cards = [...current].reverse().map((tree) => {
      const open = expanded.get(tree.task.id) ?? tree.status !== "completed";
      const heading = element(
        "button",
        { type: "button", className: "timeline-heading", ariaExpanded: String(open) },
        element("span", { className: "timeline-title" }, tree.task.title),
        element("span", { className: `timeline-state ${tree.status}` }, WORDS[tree.status]),
      );
      heading.dataset.timelineFocus = `tree:${tree.task.id}`;
      heading.addEventListener("click", () => {
        expanded.set(tree.task.id, !open);
        render();
      });
      const clock = element("span", { className: "timeline-elapsed" }, elapsed(tree, Date.now()));
      clocks.push({ element: clock, tree });
      const facts = said(tree);
      const body = element(
        "div",
        { className: "timeline-tasks", hidden: !open },
        ...(facts.length ? [element("div", { className: "timeline-goal-facts" }, ...facts)] : []),
        ...tree.children.flatMap((child) => rows(child, 0)),
      );
      const card = element(
        "article",
        { className: "timeline-tree" },
        heading,
        progress(tree.progress, tree.task.title),
        element(
          "div",
          { className: "timeline-counts" },
          element(
            "span",
            {},
            `${percent(tree.progress.completed)}% · ${tree.leaves_done} / ${tree.leaves} steps complete`,
          ),
          clock,
        ),
        body,
      );
      card.dataset.id = tree.task.id;
      card.dataset.state = tree.status;
      return card;
    });
    list.replaceChildren(
      ...(cards.length ? cards : [element("p", { className: "note" }, "No task timeline yet.")]),
    );
    if (focused)
      Array.from(list.querySelectorAll<HTMLElement>("[data-timeline-focus]"))
        .find((one) => one.dataset.timelineFocus === focused)
        ?.focus({ preventScroll: true });
  };

  const load = async (epoch: number) => {
    try {
      const trees = await read();
      if (!active || generation !== epoch) return;
      problem.textContent = "";
      const next = JSON.stringify(trees);
      if (signature !== next) {
        signature = next;
        current = trees;
        render();
      }
    } catch (error) {
      if (active && generation === epoch) problem.textContent = String(error);
    } finally {
      if (active && generation === epoch) {
        for (const clock of clocks) clock.element.textContent = elapsed(clock.tree, Date.now());
        timer = setTimeout(() => void load(epoch), 750);
      }
    }
  };
  const hide = () => {
    active = false;
    generation++;
    clearTimeout(timer);
    panel.hidden = true;
  };
  return {
    element: panel,
    show() {
      panel.hidden = false;
      if (active) return;
      active = true;
      void load(++generation);
    },
    hide,
    close: hide,
  };
}
