import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { element } from "../src/dom.ts";
import { sessionStatus } from "../src/session-status.ts";
import type { Session } from "../src/sessions.ts";
import { glyph, shell } from "../src/shell.ts";
import { sidebar } from "../src/sidebar.ts";
import { sidebarFrame } from "../src/sidebar-frame.ts";
import { type SessionState, sessionState } from "../src/tree-rows.ts";
import { NOW } from "./machine.ts";

const meta: Meta = { title: "Session states" };
export default meta;

type Motion = "while it goes on" | "until answered" | "until looked at" | "never";

/** What the machine tells of a session for it to stand so, when it does, and when its icon moves. */
const STANDS: Record<SessionState, [Partial<Session>, when: string, Motion]> = {
  start: [{ state: "starting" }, "Its host is starting", "while it goes on"],
  run: [{ state: "working" }, "The agent works on a turn", "while it goes on"],
  background: [
    { state: "idle", background: true },
    "The turn ended, work it started goes on",
    "while it goes on",
  ],
  delegating: [
    { state: "idle", delegating: true },
    "The turn ended or it sleeps, and a session under it works",
    "while it goes on",
  ],
  wait: [
    { state: "waiting", waiting: true },
    "The agent asked for a permission or an answer, or ended its turn with a question",
    "until answered",
  ],
  fail: [{ state: "failed", completed: 4 }, "The last turn ended in an error", "until looked at"],
  done: [
    { state: "idle", completed: 4, ending: "finished" },
    "The last turn ended with nothing asked, planned or running",
    "until looked at",
  ],
  idle: [
    { state: "idle" },
    "Not asked anything yet, or its turn was cut short or left its plan unfinished",
    "never",
  ],
  sleep: [
    { state: "sleeping", running: false },
    "Adroit put it to rest; a prompt wakes it",
    "never",
  ],
  stopped: [
    { state: "stopped", running: false },
    "Closed, and kept in the archive; Continue resumes it",
    "never",
  ],
  suspended: [
    { state: "suspended", running: false },
    "Its host was lost; Continue resumes it",
    "never",
  ],
  moved: [
    { state: "released", running: false, released: true },
    "Handed on to go on elsewhere",
    "never",
  ],
};

const ROWS = Object.entries(STANDS).map(([name, [told, when, motion]], at) => {
  const stands = name as SessionState;
  const session = (unread: boolean): Session => {
    const workspace = "/Users/me/src/bookshop";
    return {
      id: unread ? `${stands}-unread` : stands,
      title: [
        told.state,
        ...(told.completed ? ["turn ended"] : []),
        ...(told.background ? ["background"] : []),
        ...(told.delegating ? ["child working"] : []),
        ...(unread ? ["unread"] : []),
      ].join(" + "),
      cwd: workspace,
      workspace,
      worktree: workspace,
      agent: "claude",
      // The tree lists the latest first; this keeps it in the table's order.
      started: NOW - (2 * at + (unread ? 1 : 2)) * 60_000,
      running: true,
      waiting: false,
      ...told,
      unread,
    };
  };
  return {
    stands,
    when,
    motion,
    unread: motion === "until looked at" ? session(true) : undefined,
    read: session(false),
  };
});
const SESSIONS = ROWS.flatMap(({ unread, read }) => (unread ? [unread, read] : [read]));

function table(): HTMLElement {
  const cell = (name: "td" | "th", ...drawn: (Node | string)[]) => {
    const made = element(name, {}, ...drawn);
    made.style.cssText = "padding: 8px 14px; text-align: left; white-space: nowrap";
    return made;
  };
  const mark = (session: Session | undefined) =>
    session ? glyph(sessionState(session), 20, session.unread) : "";
  const badge = (session: Session | undefined) => {
    if (!session) return "";
    const { state, label, unread } = sessionStatus(session, undefined, [], NOW);
    return element("span", { className: `state-badge ${state}${unread ? " unread" : ""}` }, label);
  };
  const made = element(
    "table",
    {},
    element(
      "tr",
      {},
      ...["Unread", "Icon", "Details panel", "Moves", "When"].map((name) => cell("th", name)),
    ),
    ...ROWS.map(({ when, motion, unread, read }) => {
      return element(
        "tr",
        {},
        cell("td", mark(unread)),
        cell("td", mark(read)),
        cell("td", badge(unread), " ", badge(read)),
        cell("td", motion),
        cell("td", when),
      );
    }),
  );
  made.style.cssText = "margin: 16px; border-collapse: collapse; font-size: 12.5px";
  return made;
}

/** Every way a session stands, unread and read: its icon and badge, its row in the tree, and the list of those that need the user below the tree. */
export const EveryState: StoryObj = {
  render: () => {
    const frame = shell();
    frame.sidebar.style.setProperty("--panel-width", "300px");
    frame.element.classList.add("no-details");
    const tree = sidebar(() => NOW, { name: "workstation" }, undefined, { at: (hash) => hash });
    const all = sidebarFrame({});
    all.list([tree]);
    tree.update(SESSIONS, undefined, []);
    frame.sidebar.append(all.element);
    const scroll = element("div", { className: "center-content" }, table());
    scroll.style.overflow = "auto";
    frame.center.append(scroll);
    return frame.element;
  },
  play: ({ canvasElement }) => {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    canvasElement.querySelector<HTMLElement>('[data-key="archive"]')?.click();
    const shapes = new Set<string | undefined>();
    for (const { stands, motion, unread, read } of ROWS)
      for (const session of [unread, read]) {
        if (!session) continue;
        const drawn = canvasElement.querySelector(
          `[data-key="session:${session.id}"] .state-glyph.${stands}`,
        );
        if (!drawn) throw new Error(`the tree does not mark ${session.id} as ${stands}`);
        shapes.add(drawn.querySelector("svg")?.innerHTML);
        const moves = drawn.getAnimations({ subtree: true }).length > 0;
        const should =
          !still &&
          (motion === "while it goes on" || motion === "until answered" || session === unread);
        const faint = [drawn, drawn.parentElement?.querySelector(".list-row-name")].map(
          (part) => part != null && Number(getComputedStyle(part).opacity) < 1,
        );
        if (faint.some((one) => one !== (session.running === false)))
          throw new Error(`${session.id} is ${faint}, faint`);
        if (moves !== should) throw new Error(`${session.id} ${moves ? "moves" : "is still"}`);
      }
    if (shapes.size !== ROWS.length) throw new Error("two states are drawn alike");
    const below = [...canvasElement.querySelectorAll<HTMLElement>(".sidebar-inbox a")].map(
      (row) => row.dataset.session,
    );
    const heading = canvasElement.querySelector(".sidebar-inbox")?.ariaLabel;
    if (heading !== "Needs you") throw new Error(`the list below the tree is called ${heading}`);
    const expected = ["wait", "fail-unread", "done-unread"];
    if (JSON.stringify(below) !== JSON.stringify(expected))
      throw new Error(`below the tree: ${JSON.stringify(below)}`);
  },
};
