// The rows of the sidebar's tree: the machine, each workspace on it, the
// sessions in the workspace's own folder under a heading, then its worktrees
// with the sessions in each. A session holds the sessions it manages and the
// terminals opened from it.
// Below them all are the closed sessions, whatever workspace they were in.

import { archivePeriod } from "./archive.ts";
import {
  agentLabel,
  hasEnded,
  isClosed,
  isTended,
  type Session,
  type Stage,
  sessionTree,
  stageOf,
  type WorkedFolder,
  withoutContinued,
  worktreeName,
} from "./sessions.ts";
import type { Crumb } from "./shell.ts";
import { type Terminal, terminalName } from "./terminals.ts";
import { type Folders, treeRows as fileRows } from "./work.ts";

/** How a session stands, as Adroit marks it: waiting on the user, working, at rest with work left in the background or with its children, stopped, or moved on to be continued elsewhere. */
export type SessionState =
  | "wait"
  | "run"
  | "background"
  | "delegating"
  | "idle"
  | "sleep"
  | "moved"
  | "start"
  | "done"
  | "suspended"
  | "fail"
  | "stopped";

/** What runs in a workspace, its worktrees and sessions included. */
export interface Running {
  sessions: number;
  terminals: number;
  editors: number;
}

/** What can be closed in a folder, by id: sessions not closed, and terminals and editors running. */
export interface Closable {
  sessions: string[];
  terminals: string[];
  editors: string[];
}

/** A worktree its version control knows of a workspace. */
export interface KnownWorktree {
  path: string;
  /** The branch it is on, or what else it is called. */
  name?: string;
}

export type TreeRow =
  | { kind: "environment"; depth: 0; key: string; name: string; open: boolean; waiting: number }
  | {
      kind: "workspace";
      depth: number;
      key: string;
      name: string;
      path: string;
      open: boolean;
      running: Running;
      closable: Closable;
      scratch?: boolean;
      /** Where its buttons start a terminal. */
      startTerminal?: string;
      /** Nothing is in it any more: it is kept as sessions worked there, until the user takes it out. */
      left?: boolean;
    }
  | {
      kind: "group";
      depth: number;
      key: string;
      name: string;
      count: number;
      /** What runs under it, whether or not it is open. */
      running?: Running;
      open: boolean;
      startTerminal?: string | null;
      /** The code of the conversation terminals started there are opened from. */
      session?: string;
      /** The folder it lists the files of. */
      root?: string;
    }
  | {
      kind: "terminal";
      depth: number;
      key: string;
      id: string;
      name: string;
      cwd: string | null;
      running: boolean;
      /** The editor that runs in it. */
      editor?: string;
      /** Where the page shows it, when that is not in this environment. */
      address?: string;
      /** The code of the conversation it was opened from. */
      session?: string;
      /** Listed under its session, rather than with everything in its folder. */
      nested?: true;
      /** The worktree it is in, where a workspace lists it. */
      within?: string;
      /** Where it is, where the list says that under its name. */
      where?: Where;
    }
  | {
      kind: "file";
      depth: number;
      key: string;
      name: string;
      path: string;
      directory: boolean;
      open: boolean;
      /** Not an entry: why the folder shows none, or that it shows only some. */
      note?: true;
    }
  | {
      kind: "worktree";
      depth: number;
      key: string;
      name: string;
      path: string;
      open: boolean;
      vacant: boolean;
      running: Running;
      closable: Closable;
      scratch?: boolean;
    }
  | {
      /** The archive, or a period of it. */
      kind: "archive";
      depth: number;
      key: string;
      name: string;
      open: boolean;
      /** The closed sessions in it the filter finds, by id, the last closed first. */
      ids: string[];
      /** Whether it is a period, and not the whole archive. */
      period: boolean;
    }
  | {
      kind: "session";
      depth: number;
      key: string;
      id: string;
      code?: string;
      name: string;
      agent: string;
      state: SessionState;
      /** Whether its last turn ended and has not been looked at. */
      unread: boolean;
      stage: Stage;
      /** When it started, or was closed. */
      at: number;
      /** Where a closed one worked, as the archive names it: its workspace's name and its folder. */
      from?: { name: string; path: string };
      /** The worktree it is in, where a workspace lists it. */
      within?: string;
      /** Where it works, where the list says that under its name. */
      where?: Where;
      /** What the session that manages it is called, or its code where it is not known here. */
      parent?: string;
      /** Listed under the session that manages it. */
      nested?: true;
      /** The last of the sessions listed under its parent. */
      last?: true;
      /** What the list puts right under it, and whether that is shown. */
      under?: Under;
      /** Where a new session beside this one starts; a scratch one's starts in scratch. */
      startIn?: string;
    };

/** A place as the list names it: its workspace's name, its worktree's where that differs, and its folder. */
export interface Where {
  workspace: string;
  worktree?: string;
  path: string;
}

/** What hangs under a session in the list: the sessions it manages and the terminals and editors opened from it, by count. */
export interface Under {
  sessions: number;
  terminals: number;
  editors: number;
  open: boolean;
}

/** What each workspace lists under it, which the user may hide. */
export const PARTS = ["files", "sessions", "terminals", "editors", "worktrees"] as const;
export type Part = (typeof PARTS)[number];

/** What the tree is drawn for. */
export interface TreeOptions {
  /** The machine's name, its heading's. */
  machine: string;
  /** Words that keep only the sessions they find. */
  filter: string;
  /** The time, by which the closed sessions are put in periods. */
  now: number;
  /** Whether each row the user opened or folded is open, by its key; the rest are as they start. */
  turned?: ReadonlyMap<string, boolean>;
  /** What the user opened or folded of what the filter found, which starts open whatever `turned` says. */
  narrowed?: ReadonlyMap<string, boolean>;
  /** Whether the rows the user neither opened nor folded are open, but for the folders in the files. */
  unfolded?: boolean;
  terminals?: readonly Terminal[];
  /** The folders sessions worked in, whose workspaces stay once nothing is in them. */
  folders?: readonly WorkedFolder[];
  /** The parts no workspace shows. */
  hidden?: ReadonlySet<Part>;
  /** The scratch folder, whose workspace is listed whether or not anything is in it. */
  scratch?: string;
  /** The worktrees version control knows of each workspace, by its path. */
  worktrees?: ReadonlyMap<string, readonly KnownWorktree[]>;
  /** The folders listed under the Files headings, as they were read; none lists no files. */
  files?: Folders;
}

/** The key of the folder `path` in the files of the worktree `root`. */
function folderKey(root: string, path: string): string {
  return `folder:${root}:${path}`;
}

/** The folders of `root` the user opened in its files. */
function openFolders(root: string, turned: ReadonlyMap<string, boolean>): Set<string> {
  const under = folderKey(root, "");
  return new Set(
    [...turned].flatMap(([key, open]) =>
      open && key.startsWith(under) ? [key.slice(under.length)] : [],
    ),
  );
}

export function sessionState(session: Session): SessionState {
  if (session.running && session.waiting) return "wait";
  switch (session.state) {
    case "starting":
      return "start";
    case "working":
      return "run";
    case "waiting":
      return "wait";
    case "idle":
      if (session.ending === "asked") return "wait";
      if (session.background) return "background";
      if (session.delegating) return "delegating";
      return session.ending === "finished" ? "done" : "idle";
    case "sleeping":
      return session.delegating && session.ending !== "asked" ? "delegating" : "sleep";
    case "stopped":
      return "stopped";
    case "suspended":
      return "suspended";
    case "failed":
      return "fail";
    case "released":
      return "moved";
  }
  if (!session.running) return session.released ? "moved" : "idle";
  return session.waiting ? "wait" : "run";
}

/** The last part of `path`, by which a place is named. */
export function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** What a session is called: its agent, and the folder below its worktree it works in. */
export function sessionName(session: Session): string {
  if (session.title) return session.title;
  const within = withinWorktree(session);
  const agent = agentLabel(session.agent);
  return within === "" ? agent : `${agent} · ${within}`;
}

function calledBy(code: string, session: Session | undefined): string {
  return session?.title ? `${session.title} (${code})` : code;
}

/** A session's window's name: the name it was given, else the conversation's title as the Chat reads it. */
export function windowName(session: Session, chatTitle?: string): string {
  if (session.title) return session.title;
  const title = chatTitle?.trim();
  // The Chat says "New session" while it has nothing to name the session by.
  return title && title !== "New session" ? title : sessionName(session);
}

function withinWorktree(session: Session): string {
  return session.cwd.startsWith(`${session.worktree}/`)
    ? session.cwd.slice(session.worktree.length + 1)
    : "";
}

function finds(session: Session, words: string): boolean {
  if (words === "") return true;
  return [
    session.scratch ? "Scratch" : "",
    session.title ?? "",
    session.code ?? "",
    session.workspace,
    session.worktree,
    session.cwd,
    session.agent,
    agentLabel(session.agent),
  ].some((text) => text.toLowerCase().includes(words));
}

function findsTerminal(terminal: Terminal, words: string): boolean {
  return (
    words === "" ||
    [
      terminal.scratch ? "Scratch" : "",
      terminal.name,
      terminal.title,
      terminal.program,
      terminal.cwd,
      terminal.workspace,
      terminal.worktree,
    ].some((text) => text?.toLowerCase().includes(words))
  );
}

/** The tree's rows for `sessions`: what is folded hides what it holds. */
export function treeRows(sessions: readonly Session[], options: TreeOptions): TreeRow[] {
  const words = options.filter.trim().toLowerCase();
  const turned = options.turned ?? new Map<string, boolean>();
  const unfolded = options.unfolded === true;
  const open = (key: string, first: boolean) =>
    words === "" ? (turned.get(key) ?? (unfolded || first)) : (options.narrowed?.get(key) ?? true);
  const placed = listed(sessions)
    .filter((session) => !isClosed(session))
    .map((session) =>
      session.scratch
        ? { ...session, workspace: session.scratch.root, worktree: session.scratch.directory }
        : session,
    );
  const shows = (part: Part) => options.hidden?.has(part) !== true;
  // With the sessions hidden, the terminals opened from them are listed by their folder.
  const codes = new Set(shows("sessions") ? placed.map((session) => session.code) : []);
  const found = new Set(placed.filter((session) => finds(session, words)));
  const { held, loose } = holdTerminals(options.terminals ?? [], words, codes, found);
  const kept = placed.filter(
    (session) => found.has(session) || (session.code !== undefined && held.has(session.code)),
  );
  const rows: TreeRow[] = [];
  const environment = open("environment", true);
  rows.push({
    kind: "environment",
    depth: 0,
    key: "environment",
    name: options.machine,
    open: environment,
    waiting: kept.filter((session) => sessionState(session) === "wait").length,
  });
  if (!environment) return rows;
  const drawing = { rows, open, shows };
  const programGroups = (...rest: ProgramPlace) => programRows(drawing, ...rest);
  const { latest, managing, managed } = families(kept);
  /** What runs in a place of the tree: its sessions, its terminals and its editors. */
  const workRows = (
    depth: number,
    prefix: string,
    place: string,
    listed: readonly Session[],
    terminals: readonly { terminal: Terminal; at: Session | Terminal }[],
    cwd: string,
    within: (one: Session | Terminal) => string | undefined = () => undefined,
  ) => {
    const inWorktree = (one: Session | Terminal) => {
      const name = within(one);
      return name === undefined ? {} : { within: name };
    };
    // A workspace lists each session under the one that manages it, wherever
    // that works; a worktree only where both are in it, and so leaves none out.
    const everywhere = prefix === "";
    const isUnder = (one: Session) => {
      const parent = managing(one);
      return parent !== undefined && (everywhere || listed.includes(parent));
    };
    const top = listed.filter((one) => !isUnder(one));
    if (top.length > 0 && shows("sessions")) {
      const key = `${prefix}sessions:${place}`;
      const opened = open(key, true);
      // A conversation's terminals are listed under the latest of its sessions alone.
      const opens = (one: Session) =>
        one.code !== undefined && latest.get(one.code)?.id === one.id
          ? (held.get(one.code) ?? [])
          : [];
      rows.push({
        kind: "group",
        depth,
        key,
        name: "Sessions",
        count: top.length,
        running: runningIn({ sessions: listed, terminals: listed.flatMap(opens) }),
        open: opened,
      });
      const sessionRows = (session: Session, depth: number, nested = false) => {
        const elsewhere =
          session.workspace !== (listed[0]?.workspace ?? session.workspace)
            ? { within: baseName(session.workspace) }
            : inWorktree(session);
        rows.push({
          kind: "session",
          depth,
          key: `${prefix}session:${session.id}`,
          id: session.id,
          code: session.code,
          name: session.title || withinWorktree(session) || "Session",
          agent: agentLabel(session.agent),
          state: sessionState(session),
          unread: session.unread === true,
          stage: stageOf(session),
          at: session.started,
          ...(session.parent === undefined
            ? {}
            : { parent: calledBy(session.parent.code, latest.get(session.parent.code)) }),
          ...(nested ? { nested } : {}),
          ...elsewhere,
          ...(session.scratch ? {} : { startIn: session.worktree }),
        });
        if (session.code === undefined) return;
        const children = (managed.get(session) ?? []).filter(
          (one) => everywhere || listed.includes(one),
        );
        if (children.length > 0) {
          const key = `${prefix}session-children:${session.code}`;
          // The user talks with the parent, and opens a child only to look into it.
          const opened = open(key, false);
          rows.push({
            kind: "group",
            depth: depth + 1,
            key,
            name: "Children",
            count: children.length,
            running: runningIn({ sessions: children, terminals: children.flatMap(opens) }),
            open: opened,
          });
          if (opened) for (const child of children) sessionRows(child, depth + 2, true);
        }
        programGroups(
          depth + 1,
          `${prefix}session-`,
          session.code,
          opens(session),
          session.cwd,
          () => ({}),
          session.code,
        );
      };
      if (opened) for (const session of top) sessionRows(session, depth + 1);
    }
    const places = new Map(terminals.map(({ terminal, at }) => [terminal, at]));
    programGroups(depth, prefix, place, [...places.keys()], cwd, (terminal) => ({
      ...(terminal.session !== undefined && held.has(terminal.session)
        ? { session: terminal.session }
        : {}),
      ...inWorktree(places.get(terminal) ?? terminal),
    }));
  };
  /** What is in a workspace, or in one of its worktrees, whether or not the filter finds it. */
  const inside = (workspace: string, scratch: boolean, worktree?: string) => {
    const holds = (one: Session | Terminal) =>
      one.workspace === workspace &&
      Boolean(one.scratch) === scratch &&
      (worktree === undefined || one.worktree === worktree);
    const owners = new Map<string, Session>();
    for (const one of placed) {
      if (one.code === undefined) continue;
      const known = owners.get(one.code);
      if (!known || one.started > known.started) owners.set(one.code, one);
    }
    return {
      sessions: placed.filter(holds),
      terminals: (options.terminals ?? []).filter((one) => {
        const owner = one.session === undefined ? undefined : owners.get(one.session);
        if (owner) return one.running && holds(owner);
        const { scratch: kept } = one;
        return (
          one.running &&
          holds(kept ? { ...one, workspace: kept.root, worktree: kept.directory } : one)
        );
      }),
    };
  };
  const grouped: (ReturnType<typeof sessionTree>[number] & { scratch?: boolean })[] = [
    ...sessionTree(kept.filter((one) => !one.scratch)),
    ...sessionTree(kept.filter((one) => one.scratch)).map((one) => ({ ...one, scratch: true })),
  ];
  const unknown = loose.filter((terminal) => !terminal.workspace || !terminal.worktree);
  programGroups(1, "", "environment", unknown, null, () => ({}));
  for (const terminal of loose) {
    if (!terminal.workspace || !terminal.worktree) continue;
    let workspace = grouped.find(
      (group) =>
        group.workspace === terminal.workspace &&
        Boolean(group.scratch) === Boolean(terminal.scratch),
    );
    if (!workspace) {
      workspace = {
        workspace: terminal.workspace,
        worktrees: [],
        scratch: Boolean(terminal.scratch),
      };
      grouped.push(workspace);
    }
    if (!workspace.worktrees.some((group) => group.worktree === terminal.worktree))
      workspace.worktrees.push({ worktree: terminal.worktree, sessions: [] });
  }
  const occupied = new Set([
    ...placed.filter((one) => !one.scratch).map((one) => one.workspace),
    // One opened from a conversation is listed under it, wherever it works.
    ...(options.terminals ?? [])
      .filter((one) => !one.scratch && !(one.session !== undefined && codes.has(one.session)))
      .map((one) => one.workspace),
  ]);
  const left = new Set(
    (options.folders ?? [])
      .filter(
        (one) =>
          !one.hidden &&
          !occupied.has(one.workspace) &&
          one.workspace.toLowerCase().includes(words),
      )
      .map((one) => one.workspace),
  );
  for (const workspace of left) grouped.push({ workspace, worktrees: [] });
  if (
    options.scratch !== undefined &&
    "scratch".includes(words) &&
    !grouped.some((one) => one.scratch)
  )
    grouped.push({ workspace: options.scratch, worktrees: [], scratch: true });
  const filesGroup = (depth: number, scope: string, root: string) => {
    // The filter finds work, not files.
    if (options.files === undefined || root === "" || words !== "" || !shows("files")) return;
    const key = `files:${scope}${root}`;
    const opened = open(key, false);
    rows.push({ kind: "group", depth, key, name: "Files", count: 0, open: opened, root });
    if (!opened) return;
    for (const { note, ...entry } of fileRows(root, openFolders(root, turned), options.files))
      rows.push({
        kind: "file",
        ...entry,
        depth: depth + 1 + entry.depth,
        key: note ? `note:${root}:${entry.path}` : folderKey(root, entry.path),
        ...(note ? { note } : {}),
      });
  };
  grouped.sort((a, b) => Number(Boolean(a.scratch)) - Number(Boolean(b.scratch)));
  for (const { workspace, worktrees, scratch: marked } of grouped) {
    const scratch = Boolean(marked);
    const scope = scratch ? "scratch:" : "";
    const known = scratch ? [] : (options.worktrees?.get(workspace) ?? []);
    const named = (worktree: string) =>
      scratch
        ? baseName(worktree)
        : (known.find(({ path }) => path === worktree)?.name ?? worktreeName(workspace, worktree));
    /** The worktree `one` is in, as a row of the workspace names it; none in the main one. */
    const within = (one: Session | Terminal) =>
      one.worktree && one.worktree !== workspace ? named(one.worktree) : undefined;
    /** Where each terminal of the workspace is: with its session, or else where it started. */
    const placedHere = (options.terminals ?? []).flatMap((terminal) => {
      const owner = terminal.session === undefined ? undefined : latest.get(terminal.session);
      const at =
        loose.find((one) => one.id === terminal.id) ??
        (owner && held.get(owner.code ?? "")?.includes(terminal) ? owner : undefined);
      return at?.workspace === workspace && Boolean(at.scratch) === scratch
        ? [{ terminal, at }]
        : [];
    });
    const key = `workspace:${scope}${workspace}`;
    const all = inside(workspace, scratch);
    // One where nothing is left rests folded until it is opened.
    const opened = open(key, worktrees.length > 0);
    rows.push({
      kind: "workspace",
      depth: 1,
      key,
      name: scratch ? "Scratch" : baseName(workspace),
      ...(scratch ? { scratch: true } : {}),
      ...(!scratch && left.has(workspace) ? { left: true } : {}),
      path: workspace,
      open: opened,
      running: runningIn(all),
      closable: closable(all.sessions, all.terminals),
      startTerminal: scratch ? "" : workspace,
    });
    if (!opened) continue;
    filesGroup(2, scope, workspace);
    workRows(
      2,
      "",
      `${scope}${workspace}`,
      worktrees.flatMap(({ sessions }) => sessions).sort((a, b) => b.started - a.started),
      placedHere,
      scratch ? "" : workspace,
      within,
    );
    if (!shows("worktrees")) continue;
    const inUse = worktrees.filter(({ worktree }) => worktree !== workspace);
    const others = [
      ...inUse,
      ...known
        .filter(
          ({ path, name }) =>
            path !== workspace &&
            (name ?? path).toLowerCase().includes(words) &&
            !inUse.some(({ worktree }) => worktree === path),
        )
        .map(({ path }) => ({ worktree: path, sessions: [] })),
    ];
    if (others.length === 0) continue;
    const othersKey = `worktrees:${scope}${workspace}`;
    const othersOpen = open(othersKey, inUse.length > 0);
    rows.push({
      kind: "group",
      depth: 2,
      key: othersKey,
      name: scratch ? "Folders" : "Worktrees",
      count: others.length,
      running: others
        .map(({ worktree }) => runningIn(inside(workspace, scratch, worktree)))
        .reduce((all, one) => ({
          sessions: all.sessions + one.sessions,
          terminals: all.terminals + one.terminals,
          editors: all.editors + one.editors,
        })),
      open: othersOpen,
    });
    if (!othersOpen) continue;
    for (const { worktree, sessions } of others) {
      const treeKey = `worktree:${scope}${worktree}`;
      const terminals = placedHere.filter(({ at }) => at.worktree === worktree);
      const all = inside(workspace, scratch, worktree);
      // What runs in it is listed in the workspace already.
      const treeOpen = open(treeKey, false);
      rows.push({
        kind: "worktree",
        depth: 3,
        key: treeKey,
        name: named(worktree),
        ...(scratch ? { scratch: true } : {}),
        path: worktree,
        open: treeOpen,
        running: runningIn(all),
        closable: closable(all.sessions, all.terminals),
        vacant: sessions.every(hasEnded) && !terminals.some(({ terminal }) => terminal.running),
      });
      if (!treeOpen) continue;
      filesGroup(4, scope, worktree);
      workRows(4, "worktree-", `${scope}${worktree}`, sessions, terminals, worktree);
    }
  }
  if (shows("sessions"))
    rows.push(
      ...archiveRows(
        archived(sessions).filter((session) => finds(session, words)),
        options.now,
        // Opening everything opens what is worked on; the archive only grows.
        (key, first) => (words === "" ? (turned.get(key) ?? first) : open(key, true)),
      ),
    );
  return rows;
}

/**
 * The terminals to list: those the filter finds, and those opened from a
 * session it finds. Each opened from a conversation of `codes` is held under
 * that code; the rest are loose, a scratch one placed in its scratch folder.
 * A temporary scratch terminal that ended is left out, as its session is.
 */
function holdTerminals(
  terminals: readonly Terminal[],
  words: string,
  codes: ReadonlySet<string | undefined>,
  found: ReadonlySet<Session>,
): { held: Map<string, Terminal[]>; loose: Terminal[] } {
  const foundCodes = new Set([...found].map((session) => session.code));
  const held = new Map<string, Terminal[]>();
  const loose: Terminal[] = [];
  for (const terminal of terminals) {
    if (terminal.scratch?.temporary && !terminal.running) continue;
    const owner =
      terminal.session !== undefined && codes.has(terminal.session) ? terminal.session : undefined;
    if (!findsTerminal(terminal, words) && !(owner !== undefined && foundCodes.has(owner)))
      continue;
    if (owner === undefined)
      loose.push(
        terminal.scratch
          ? { ...terminal, workspace: terminal.scratch.root, worktree: terminal.scratch.directory }
          : terminal,
      );
    else held.set(owner, [...(held.get(owner) ?? []), terminal]);
  }
  return { held, loose };
}

/** The rows being made, and how they open and which parts they show. */
interface Drawing {
  rows: TreeRow[];
  open: (key: string, first: boolean) => boolean;
  shows: (part: Part) => boolean;
}

/**
 * Where program rows go: their depth, the prefix and place of their keys, the
 * terminals listed, the folder their buttons start a terminal in, what each
 * row says besides, and the code of the conversation they were opened from.
 */
type ProgramPlace = [
  depth: number,
  prefix: string,
  place: string,
  listed: readonly Terminal[],
  cwd: string | null,
  also: (terminal: Terminal) => { session?: string; within?: string; where?: Where },
  session?: string,
];

/** The terminals of `listed`, then the editors, each under a heading of its own. */
function programRows(
  { rows, open, shows }: Drawing,
  ...[depth, prefix, place, listed, cwd, also, session]: ProgramPlace
): void {
  for (const part of ["terminals", "editors"] as const) {
    const programs = listed.filter((one) => (one.editor !== undefined) === (part === "editors"));
    if (programs.length === 0 || !shows(part)) continue;
    const key = `${prefix}${part}:${place}`;
    const opened = open(key, true);
    rows.push({
      kind: "group",
      depth,
      key,
      name: part === "editors" ? "Editors" : "Terminals",
      count: programs.length,
      running: runningIn({ sessions: [], terminals: programs }),
      open: opened,
      startTerminal: cwd,
      ...(session === undefined ? {} : { session }),
    });
    if (!opened) continue;
    for (const terminal of programs)
      rows.push({
        kind: "terminal",
        depth: depth + 1,
        key: `${prefix}terminal:${terminal.id}`,
        id: terminal.id,
        name: terminalName(terminal),
        cwd: terminal.cwd,
        running: terminal.running,
        ...(terminal.address === undefined ? {} : { address: terminal.address }),
        ...(terminal.editor === undefined ? {} : { editor: terminal.editor }),
        ...(session === undefined ? also(terminal) : { session, nested: true }),
      });
  }
}

/** The sessions of `kept` sorted by their start, the newest first. */
function newest(kept: readonly Session[]): Session[] {
  return [...kept].sort((a, b) => b.started - a.started);
}

/**
 * How the sessions `kept` manage one another: the latest session of each
 * conversation, by its code, which a child's parent names; the one that
 * manages each, where that does not lead back to itself; and those each
 * manages, the newest first.
 */
function families(kept: readonly Session[]) {
  // A conversation continued in a new session keeps its code, and its terminals go on under the latest.
  const latest = new Map<string, Session>();
  for (const session of kept) {
    if (session.code === undefined) continue;
    const known = latest.get(session.code);
    if (!known || session.started > known.started) latest.set(session.code, session);
  }
  const managing = (one: Session): Session | undefined => {
    const parentOf = ({ parent }: Session) => parent && latest.get(parent.code);
    const passed = new Set<Session>();
    for (let at = parentOf(one); at !== undefined && !passed.has(at); at = parentOf(at)) {
      if (at === one) return undefined;
      passed.add(at);
    }
    return parentOf(one);
  };
  const managed = new Map<Session, Session[]>();
  for (const session of newest(kept)) {
    const parent = managing(session);
    if (parent) managed.set(parent, [...(managed.get(parent) ?? []), session]);
  }
  return { latest, managing, managed };
}

/** The session that manages the one with the id `session` among those the rows stand by, which a closed one is not. */
export function managerOf(sessions: readonly Session[], session: string): Session | undefined {
  const kept = listed(sessions).filter((each) => !isClosed(each));
  const one = kept.find((each) => each.id === session);
  return one === undefined ? undefined : families(kept).managing(one);
}

/**
 * The sessions of the environment as a flat list under its heading: those
 * whose agent runs, then those asleep or interrupted, the newest first in
 * each, with a child under its parent, and the terminals and editors opened
 * from each under it, as the tree has them. The terminals and editors no
 * listed session opened follow the sessions, each saying where it is. Files
 * are left to the tree; the archive follows as the tree has it.
 */
export function listRows(sessions: readonly Session[], options: TreeOptions): TreeRow[] {
  const words = options.filter.trim().toLowerCase();
  const turned = options.turned ?? new Map<string, boolean>();
  const unfolded = options.unfolded === true;
  const open = (key: string, first: boolean) =>
    words === "" ? (turned.get(key) ?? (unfolded || first)) : (options.narrowed?.get(key) ?? true);
  const shows = (part: Part) => options.hidden?.has(part) !== true;
  const placed = listed(sessions).filter((session) => !isClosed(session));
  const found = new Set(placed.filter((session) => finds(session, words)));
  // With the sessions hidden, the terminals opened from them are listed by their folder.
  const codes = new Set(shows("sessions") ? placed.map((session) => session.code) : []);
  const { held, loose } = holdTerminals(options.terminals ?? [], words, codes, found);
  const kept = placed.filter(
    (session) => found.has(session) || (session.code !== undefined && held.has(session.code)),
  );
  const rows: TreeRow[] = [];
  const environment = open("environment", true);
  rows.push({
    kind: "environment",
    depth: 0,
    key: "environment",
    name: options.machine,
    open: environment,
    waiting: kept.filter((session) => sessionState(session) === "wait").length,
  });
  if (!environment) return rows;
  const drawing = { rows, open, shows };
  const { latest, managing, managed } = families(kept);
  const top = shows("sessions") ? kept.filter((one) => managing(one) === undefined) : [];
  const where = (one: Session | Terminal): Where | undefined => {
    const { scratch } = one;
    const path = one.cwd ?? one.worktree;
    if (scratch && path)
      return {
        workspace: "Scratch",
        ...(scratch.directory === scratch.root ? {} : { worktree: baseName(scratch.directory) }),
        path,
      };
    if (!one.workspace || !one.worktree || !path) return undefined;
    const known = options.worktrees?.get(one.workspace) ?? [];
    const worktree =
      one.worktree === one.workspace
        ? undefined
        : (known.find(({ path }) => path === one.worktree)?.name ??
          worktreeName(one.workspace, one.worktree));
    return {
      workspace: baseName(one.workspace),
      ...(worktree === undefined ? {} : { worktree }),
      path,
    };
  };
  const sessionRows = (session: Session, depth: number, nested?: { last: boolean }) => {
    const children = managed.get(session) ?? [];
    // A conversation's terminals are listed under the latest of its sessions alone.
    const programs =
      session.code !== undefined && latest.get(session.code)?.id === session.id
        ? (held.get(session.code) ?? [])
        : [];
    const count = (part: Part) =>
      shows(part)
        ? programs.filter((one) => (one.editor !== undefined) === (part === "editors")).length
        : 0;
    const under = {
      sessions: children.length,
      terminals: count("terminals"),
      editors: count("editors"),
    };
    const hangs = under.sessions + under.terminals + under.editors > 0;
    const opened = session.code === undefined || open(`under:${session.code}`, false);
    const at = where(session);
    rows.push({
      kind: "session",
      depth,
      key: `session:${session.id}`,
      id: session.id,
      code: session.code,
      name: session.title || withinWorktree(session) || "Session",
      agent: agentLabel(session.agent),
      state: sessionState(session),
      unread: session.unread === true,
      stage: stageOf(session),
      at: session.started,
      ...(at === undefined ? {} : { where: at }),
      ...(session.parent === undefined
        ? {}
        : { parent: calledBy(session.parent.code, latest.get(session.parent.code)) }),
      ...(nested ? { nested: true } : {}),
      ...(nested?.last ? { last: true } : {}),
      ...(hangs ? { under: { ...under, open: opened } } : {}),
      ...(session.scratch ? {} : { startIn: session.worktree }),
    });
    if (!opened) return;
    for (const [at, child] of children.entries())
      sessionRows(child, depth + 1, { last: at === children.length - 1 });
    if (session.code !== undefined)
      programRows(
        drawing,
        depth + 1,
        "session-",
        session.code,
        programs,
        session.cwd,
        () => ({}),
        session.code,
      );
  };
  for (const tier of [top.filter((one) => one.running), top.filter((one) => !one.running)])
    for (const session of newest(tier)) sessionRows(session, 1);
  programRows(drawing, 1, "", "list", loose, null, (terminal) => {
    const at = where(terminal);
    return at === undefined ? {} : { where: at };
  });
  if (!shows("sessions")) return rows;
  rows.push(
    ...archiveRows(
      archived(sessions).filter((session) => finds(session, words)),
      options.now,
      // Opening everything opens what is worked on; the archive only grows.
      (key, first) => (words === "" ? (turned.get(key) ?? first) : open(key, true)),
    ),
  );
  return rows;
}

/** The archive of the sessions `kept`, the last closed first, in periods. */
function archiveRows(
  kept: readonly Session[],
  now: number,
  open: (key: string, first: boolean) => boolean,
): TreeRow[] {
  if (kept.length === 0) return [];
  const all = { key: "archive", open: open("archive", false) };
  const rows: TreeRow[] = [
    {
      kind: "archive",
      depth: 1,
      name: "Archived",
      ids: kept.map((one) => one.id),
      period: false,
      ...all,
    },
  ];
  if (!all.open) return rows;
  const periods = new Map<string, { name: string; recent: boolean; sessions: Session[] }>();
  for (const session of kept) {
    const { key, name, recent } = archivePeriod(closedAt(session), now);
    const held = periods.get(key) ?? { name, recent, sessions: [] };
    periods.set(key, held);
    held.sessions.push(session);
  }
  for (const [period, { name, recent, sessions }] of periods) {
    const key = `archive:${period}`;
    const opened = open(key, recent);
    rows.push({
      kind: "archive",
      depth: 2,
      key,
      name,
      open: opened,
      ids: sessions.map((one) => one.id),
      period: true,
    });
    for (const session of opened ? sessions : [])
      rows.push({
        kind: "session",
        depth: 3,
        key: `session:${session.id}`,
        id: session.id,
        code: session.code,
        name: session.title || withinWorktree(session) || "Session",
        agent: agentLabel(session.agent),
        state: sessionState(session),
        unread: session.unread === true,
        stage: "closed",
        at: closedAt(session),
        from: {
          name: session.scratch ? "Scratch" : baseName(session.workspace),
          path: session.cwd,
        },
        ...(session.scratch ? {} : { startIn: session.worktree }),
      });
  }
  return rows;
}

/** When `session` was closed; a server from before it was kept tells only when it started. */
function closedAt(session: Session): number {
  return session.closed ?? session.started;
}

function runningIn({
  sessions,
  terminals,
}: {
  sessions: readonly Session[];
  terminals: readonly Terminal[];
}): Running {
  const running = closable([], terminals);
  return {
    sessions: sessions.filter((one) => !hasEnded(one)).length,
    terminals: running.terminals.length,
    editors: running.editors.length,
  };
}

/** What of `sessions` and `terminals` can be closed. */
export function closable(sessions: readonly Session[], terminals: readonly Terminal[]): Closable {
  const running = terminals.filter((one) => one.running);
  return {
    sessions: withoutContinued(sessions)
      .filter((one) => !isClosed(one))
      .map((one) => one.id),
    terminals: running.filter((one) => one.editor === undefined).map((one) => one.id),
    editors: running.filter((one) => one.editor !== undefined).map((one) => one.id),
  };
}

/**
 * The closed ones of `sessions`, the last closed first: a conversation once,
 * and temporary scratch ones too, which could not be deleted unseen.
 */
function archived(sessions: readonly Session[]): Session[] {
  return withoutContinued(sessions)
    .filter(isClosed)
    .sort((a, b) => closedAt(b) - closedAt(a) || b.started - a.started);
}

/** Those of `sessions` the tree lists: a conversation once, where it last went on, and no temporary scratch one that ended. */
function listed(sessions: readonly Session[]): Session[] {
  return withoutContinued(sessions).filter(
    (session) => !(session.scratch?.temporary && !session.running),
  );
}

export type Need = "wait" | "fail" | "done";

/** What needs the user, the most pressing first. */
const NEEDS: readonly Need[] = ["wait", "fail", "done"];

/** What `session` needs the user for: a question until it is answered, a turn's end until it is looked at. */
export function need(session: Session): Need | undefined {
  const state = sessionState(session);
  if (state === "wait") return state;
  return (state === "fail" || state === "done") && session.unread ? state : undefined;
}

/**
 * The sessions that need the user: asking something, or with a turn that failed
 * or finished unread, neither asleep nor closed, and with no parent to deal with it.
 */
export function needing(sessions: readonly Session[]): Session[] {
  const kept = listed(sessions).filter(
    (one) => one.state !== "sleeping" && !isClosed(one) && !isTended(one),
  );
  return NEEDS.flatMap((one) => kept.filter((session) => need(session) === one));
}

/** How many sessions wait on the user, and how many are working. */
export function standing(sessions: readonly Session[]): { waiting: number; working: number } {
  let waiting = 0;
  let working = 0;
  for (const session of sessions) {
    const state = sessionState(session);
    if (state === "wait") waiting += isTended(session) ? 0 : 1;
    else if (state === "run") working++;
  }
  return { waiting, working };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When something at `at` happened, as a row says it: the time today, else the day. */
export function when(at: number, now: number): string {
  const then = new Date(at);
  const today = new Date(now);
  if (then.toDateString() === today.toDateString()) {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  }
  return `${MONTHS[then.getMonth()]} ${then.getDate()}`;
}

/** Where `session` is, as the header says it: the machine, its workspace, its worktree, the session. */
export function sessionCrumbs(machine: string, session: Session): Crumb[] {
  const scratch = session.scratch;
  if (scratch)
    return [
      { icon: "device-desktop", text: machine },
      { icon: "folder", text: "Scratch", title: scratch.root },
      ...(scratch.directory === scratch.root
        ? []
        : [
            {
              icon: "folder" as const,
              text: baseName(scratch.directory),
              title: scratch.directory,
            },
          ]),
      { icon: "file-text", text: sessionName(session) },
    ];
  const named = worktreeName(session.workspace, session.worktree);
  return [
    { icon: "device-desktop", text: machine },
    { icon: "folder", text: baseName(session.workspace), title: session.workspace },
    ...(named === ""
      ? []
      : [{ icon: "git-branch" as const, text: named, title: session.worktree, mono: true }]),
    { icon: "file-text", text: sessionName(session) },
  ];
}

/** What heads an environment's part of the tree. */
export interface Headed {
  name: string;
  /** Its machine's name, where `name` is not that. */
  machine?: string;
  /** Its machine, as seen from the window: the one it runs on, the one that serves it elsewhere, or another. */
  seen?: "here" | "serving" | "remote";
}

/** The line under an environment's name: the machine it is on, and that it is not linked for `standing`. */
export function headingNote(
  { name, machine, seen }: Headed,
  standing?: string,
): string | undefined {
  const where = seen === "here" ? (name === THIS_COMPUTER ? undefined : THIS_COMPUTER) : machine;
  if (standing !== undefined && standing !== LINKING)
    return where === undefined ? "Not linked" : `Not linked · ${where}`;
  return where ?? (seen === "remote" ? "Remote" : undefined);
}

/** Why a machine is not linked while it is first being linked. */
export const LINKING = "linking";

export const THIS_COMPUTER = "This computer";

/** What the tree calls the machine at `host`: this computer, or the host's first name. */
export function machineName(host: string): string {
  if (["", "localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) return THIS_COMPUTER;
  return host.split(".")[0] ?? host;
}
