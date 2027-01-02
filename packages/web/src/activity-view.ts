// What a session has at work, in the details: its subagents and shells, how
// they went, and the processes its agent started.

import { formatClock, formatElapsed } from "@adroit-app/chat-core";
import {
  processOf,
  type Step,
  subagentDetail,
  tail,
  type Work,
  type WorkState,
} from "./activity.ts";
import type { Choice } from "./context-menu.ts";
import {
  chips,
  DetailRows,
  DetailSection,
  type KeyedRow,
  moreAct,
  openFacts,
  openHeading,
  openWords,
  type RowAct,
  type RowShown,
  type Tone,
} from "./detail-rows.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { askDialog } from "./machine-add.ts";
import {
  memory,
  type ProcessDetails,
  type ProcessNode,
  type ProcessReading,
  type ProcessSource,
  pollProcesses,
  processKey,
  processTree,
  type SessionProcess,
  type StopHow,
  under,
} from "./processes.ts";

/** Where in the conversation work is shown from here; each is absent where it cannot be. */
export interface ActivityReach {
  entry?(id: string): void;
  subagent?(id: string): void;
  terminal?(id: string): void;
}

export interface ActivityView extends DetailView {
  /** `running` is whether the session is: only then has it processes. */
  update(work: readonly Work[], running: boolean): void;
}

const SHOWN = ["All", "Subagents", "Shells", "Processes"] as const;
type Shown = (typeof SHOWN)[number];

const MARKS: Readonly<
  Record<WorkState, { icon: "loader" | "check" | "x" | "player-stop"; tone?: Tone }>
> = {
  running: { icon: "loader", tone: "run" },
  done: { icon: "check", tone: "done" },
  failed: { icon: "x", tone: "fail" },
  ended: { icon: "player-stop" },
};

/** How long a process asked to end is given before ending it by force is offered. */
const PATIENCE_MS = 5000;
const FINISHED = 10;
const OUTPUT_LINES = 8;
/** Processes under one this many or more start folded. */
const MANY = 5;

/**
 * The session's activity; `brief`, only what runs, for beside other parts.
 */
export function activityView(
  source: ProcessSource | undefined,
  reach: ActivityReach,
  brief = false,
): ActivityView {
  const active = new DetailSection("Running");
  const finished = new DetailSection("Finished", FINISHED);
  const others = new DetailSection("Other processes");
  const note = element("p", { className: "detail-note", role: "status", hidden: true });
  let filter: Shown = "All";
  const bar = chips(SHOWN, (name) => {
    filter = name;
    draw();
  });
  const briefly = new DetailRows();
  const panel = element(
    "div",
    { className: "detail-panel activity" },
    ...(brief ? [briefly.element] : [bar, active.element, finished.element, others.element]),
    note,
  );
  let work: readonly Work[] = [];
  let sessionRuns = false;
  let reading: ProcessReading = { processes: [], shares: new Map(), error: null };
  let poll: ReturnType<typeof pollProcesses> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let shown = false;
  const asked = new Map<string, number>();
  const looked = new Map<string, ProcessDetails | "reading" | "failed">();
  const open = new Set<string>();

  const look = async (process: SessionProcess) => {
    const key = processKey(process);
    if (!source?.details || looked.get(key) === "reading") return;
    if (!looked.has(key)) looked.set(key, "reading");
    const read = await source.details(process).catch(() => "failed" as const);
    looked.set(key, read);
    draw();
  };
  const stop = (process: SessionProcess, how: StopHow = {}) => {
    asked.set(processKey(process), Date.now());
    draw();
    void poll?.stopProcess(process, how);
  };

  const uses = (processes: readonly SessionProcess[]): string => {
    const shares = processes.flatMap((one) => reading.shares.get(processKey(one)) ?? []);
    const share = shares.reduce((sum, one) => sum + one, 0);
    return [
      ...(shares.length === 0 ? [] : [`${Math.round(share * 100)}% CPU`]),
      memory(processes.reduce((sum, one) => sum + one.memory, 0)),
    ].join(" · ");
  };
  /** A shell is told with all it runs: its own process only waits for them. */
  const counted = (node: ProcessNode, whole: boolean) => (whole ? family(node) : [node.process]);
  const processFacts = (node: ProcessNode, whole: boolean): Node => {
    const { process } = node;
    const told = looked.get(processKey(process));
    const details = typeof told === "object" ? told : undefined;
    const below = under(node);
    return openFacts(
      ["PID", `${process.pid}${below > 0 ? ` · ${below} under it` : ""}`],
      ["Command", element("span", { className: "mono" }, process.command || process.name)],
      ["Uses", uses(counted(node, whole))],
      ...(details && details.ports.length > 0
        ? [["Listens on", portsOf(details.ports)] as [string, Node]]
        : []),
      ...(details?.folder
        ? [["Folder", element("span", { className: "mono" }, details.folder)] as [string, Node]]
        : []),
    );
  };
  const portsOf = (ports: readonly number[]): HTMLElement =>
    element(
      "span",
      { className: "detail-ports" },
      ...ports.map((port) => {
        const address = source?.address?.(port);
        if (address === undefined) return `port ${port}`;
        const link = element(
          "a",
          { href: address, target: "_blank", rel: "noopener noreferrer" },
          `localhost:${port}`,
        );
        if (!source?.browse) return link;
        const outside = element(
          "button",
          {
            type: "button",
            className: "icon-button",
            title: "Open in the browser",
            ariaLabel: `Open port ${port} in the browser`,
          },
          icon("external-link", 12),
        );
        outside.addEventListener("click", () => source.browse?.(address));
        return element("span", {}, link, outside);
      }),
    );
  const processContent = (node: ProcessNode, whole: boolean): string =>
    JSON.stringify([uses(counted(node, whole)), under(node), looked.get(processKey(node.process))]);
  /** Told of each opening and closing, so that what is open is read again as it changes. */
  const following = (process: SessionProcess | undefined) => (on: boolean) => {
    if (!process) return;
    const key = processKey(process);
    if (!on) {
      open.delete(key);
      return;
    }
    open.add(key);
    void look(process);
  };

  /** What a row says while its process is being stopped. */
  const stopping = (process: SessionProcess, withChildren: boolean): Partial<RowShown> => {
    const at = asked.get(processKey(process));
    if (at === undefined) return {};
    if (Date.now() - at < PATIENCE_MS) return { mark: "loader", tone: "run", says: "Stopping…" };
    return {
      says: `Still running ${formatElapsed(PATIENCE_MS)} after Stop`,
      saysTone: "fail",
      urges: {
        label: "Force stop",
        icon: "player-stop",
        run: () => stop(process, { force: true, withChildren }),
      },
    };
  };
  const age = (startedAt: number | null): string[] =>
    startedAt === null ? [] : [formatElapsed(Date.now() - startedAt)];

  const toChat = (one: Work): RowAct[] => {
    const { entry } = one;
    const opens = one.kind === "subagent" ? reach.subagent : reach.terminal;
    return [
      ...(entry !== null && reach.entry
        ? [
            {
              icon: "message",
              title: "Show in the conversation",
              run: () => reach.entry?.(entry),
            } as const,
          ]
        : []),
      ...(one.kind !== "other" && opens
        ? [
            {
              icon: "arrow-up-right",
              title: one.kind === "subagent" ? "Open its transcript" : "Open its output",
              run: () => opens(one.id),
            } as const,
          ]
        : []),
    ];
  };

  const stepRow = (step: Step): KeyedRow => {
    const mark = MARKS[step.state];
    return {
      key: step.id,
      shown: {
        mark: mark.icon,
        tone: mark.tone,
        title: step.title,
        says: step.state === "failed" ? step.says : null,
        saysTone: "fail",
        end: step.ms === null ? [] : [formatElapsed(step.ms)],
      },
    };
  };
  const workRow = (one: Work, nodes: readonly ProcessNode[]): KeyedRow => {
    const process = processOf(one, reading.processes);
    const node = process && find(nodes, process);
    const mark = MARKS[one.state];
    const runs = one.state === "running";
    const row: RowShown = {
      mark: one.kind === "shell" && runs ? "terminal" : mark.icon,
      tone: mark.tone,
      title: one.name,
      mono: one.kind === "shell",
      says: one.says,
      end: runs ? age(one.startedAt) : one.endedAt === null ? [] : [formatClock(one.endedAt)],
      acts: [
        ...(process
          ? [
              {
                icon: "player-stop",
                title: "Stop",
                run: () => stop(process, { withChildren: true }),
              } as const,
            ]
          : []),
        ...toChat(one),
      ],
      ...(process ? stopping(process, true) : {}),
    };
    if (one.subagent) {
      const { subagent } = one;
      const last = subagent.entries.at(-1);
      row.opens = {
        content: `${subagent.entries.length} ${last?.kind === "tool" ? last.status : last?.id} ${one.state}`,
        draw() {
          const detail = subagentDetail(subagent, Date.now());
          const steps = new DetailRows();
          steps.draw(detail.steps.map(stepRow));
          return [
            ...(detail.task ? [openHeading("Asked to"), clipped(detail.task)] : []),
            ...(detail.steps.length > 0
              ? [openHeading(`Steps · ${detail.steps.length}`), scrolled(steps.element)]
              : []),
            ...(detail.files.length > 0
              ? [openHeading("Files"), openWords(detail.files.map(nameOf).join(", "))]
              : []),
            ...(detail.task === null && detail.steps.length === 0
              ? [openWords("It has done nothing yet.")]
              : []),
          ];
        },
      };
    } else if (one.terminal) {
      const said = tail(one.terminal.output, OUTPUT_LINES);
      row.opens = {
        content: `${said} ${node ? processContent(node, true) : ""}`,
        opened: following(process),
        draw: () => [
          said === ""
            ? openWords("It has written nothing.")
            : element("pre", { className: "detail-output" }, said),
          ...(node ? [openHeading("Process"), processFacts(node, true)] : []),
        ],
      };
    }
    return { key: `${one.kind} ${one.id}`, shown: row };
  };

  const processRow = (node: ProcessNode): KeyedRow => {
    const { process } = node;
    const below = under(node);
    const choices = (): Choice[] => [
      ...(below > 0
        ? [
            {
              label: `Stop with the ${below} under it`,
              icon: "player-stop",
              run: () => stop(process, { withChildren: true }),
            } as const,
          ]
        : []),
      {
        label: "Force stop…",
        icon: "player-stop",
        danger: true,
        apart: below > 0,
        run: () =>
          askDialog(
            {
              title: `Force stop ${process.name}`,
              body:
                below > 0
                  ? `It ends at once, with the ${below} under it, and cannot save what it was doing.`
                  : "It ends at once and cannot save what it was doing.",
              go: "Force stop",
              risk: "danger",
            },
            () => stop(process, { force: true, withChildren: true }),
          ),
      },
    ];
    return {
      key: processKey(process),
      shown: {
        mark: "cpu",
        title: process.command || process.name,
        mono: true,
        says: below > 0 ? `${below === 1 ? "1 process" : `${below} processes`} under it` : null,
        end: [...age(process.started * 1000), memory(process.memory)],
        acts: [{ icon: "player-stop", title: "Stop", run: () => stop(process) }, moreAct(choices)],
        under: node.children.map(processRow),
        folded: below >= MANY,
        opens: {
          content: processContent(node, false),
          opened: following(process),
          draw: () => [processFacts(node, false)],
        },
        ...stopping(process, false),
      },
    };
  };

  const draw = () => {
    const processes = sessionRuns ? reading.processes : [];
    const keys = new Set(processes.map(processKey));
    for (const key of asked.keys()) if (!keys.has(key)) asked.delete(key);
    for (const key of looked.keys()) if (!keys.has(key)) looked.delete(key);
    const nodes = processTree(processes);
    const wanted = work.filter(
      (one) =>
        filter === "All" ||
        (filter === "Subagents" && one.kind === "subagent") ||
        (filter === "Shells" && one.kind === "shell"),
    );
    const runs = wanted.filter((one) => one.state === "running");
    if (brief) {
      briefly.draw(runs.map((one) => workRow(one, nodes)));
      panel.classList.toggle("nothing", runs.length === 0);
      panel.dataset.count = String(runs.length);
    } else {
      active.draw(runs.map((one) => workRow(one, nodes)));
      finished.draw(
        wanted.filter((one) => one.state !== "running").map((one) => workRow(one, nodes)),
      );
      const shells = new Set(
        work.flatMap((one) => {
          const process = processOf(one, processes);
          return process ? [processKey(process)] : [];
        }),
      );
      const rest = filter === "All" ? without(nodes, shells) : filter === "Processes" ? nodes : [];
      others.draw(
        rest.map(processRow),
        rest.reduce((sum, node) => sum + 1 + under(node), 0),
      );
    }
    const empty =
      !brief && active.element.hidden && finished.element.hidden && others.element.hidden;
    note.textContent =
      (sessionRuns ? reading.error : null) ?? (empty ? "Nothing runs, and nothing has run." : "");
    note.hidden = note.textContent === "";
  };

  const follow = () => {
    const wanted = shown && sessionRuns && source !== undefined;
    if (wanted && !poll)
      poll = pollProcesses(
        source,
        (read) => {
          reading = read;
          for (const process of read.processes)
            if (open.has(processKey(process))) void look(process);
          draw();
        },
        undefined,
        () => !document.hidden && panel.closest(".app.no-details") === null,
      );
    else if (!wanted) {
      poll?.stop();
      poll = undefined;
    }
    if (shown) clock ??= setInterval(draw, 1000);
    else {
      clearInterval(clock);
      clock = undefined;
    }
  };
  draw();
  return {
    element: panel,
    update(now, running) {
      work = now;
      sessionRuns = running;
      follow();
      draw();
    },
    show() {
      panel.hidden = false;
      shown = true;
      follow();
      draw();
    },
    hide() {
      panel.hidden = true;
      shown = false;
      follow();
    },
  };
}

const nameOf = (path: string) => path.split("/").at(-1) ?? path;

/** Words that may run long, in a box that scrolls. */
function clipped(text: string): HTMLElement {
  return element("p", { className: "detail-clipped" }, text);
}

function scrolled(content: HTMLElement): HTMLElement {
  const box = element("div", { className: "detail-clipped" }, content);
  requestAnimationFrame(() => {
    box.scrollTop = box.scrollHeight;
  });
  return box;
}

const family = (node: ProcessNode): SessionProcess[] => [
  node.process,
  ...node.children.flatMap(family),
];

function find(nodes: readonly ProcessNode[], process: SessionProcess): ProcessNode | undefined {
  for (const node of nodes) {
    const found = node.process === process ? node : find(node.children, process);
    if (found) return found;
  }
  return undefined;
}

/** `nodes` without those `keys` names, wherever they stand, and what is under them. */
function without(nodes: readonly ProcessNode[], keys: ReadonlySet<string>): ProcessNode[] {
  return nodes
    .filter((node) => !keys.has(processKey(node.process)))
    .map((node) => ({ ...node, children: without(node.children, keys) }));
}
