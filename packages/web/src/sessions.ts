// The `sessions` stream's messages (crates/protocol/src/sessions.rs), and
// watching the list on it.

import type { DraftAgent, DraftKept } from "./draft.ts";
import type { ScratchPlace } from "./folders.ts";
import { keepWatch } from "./kept-watch.ts";
import type { SessionProcess } from "./processes.ts";

/** The session another answers to. */
export interface Parent {
  code: string;
  /** Whether it is there to be told and to answer: running, or asleep. */
  present: boolean;
}

export interface Session {
  scratch?: ScratchPlace;
  id: string;
  title?: string;
  code?: string;
  state?:
    | "starting"
    | "working"
    | "waiting"
    | "idle"
    | "sleeping"
    | "stopped"
    | "suspended"
    | "failed"
    | "released";
  completed?: number;
  /** Work its agent started goes on in the background. */
  background?: boolean;
  /** Work of the sessions under it goes on. The page finds it in the whole list; the machine does not tell it. */
  delegating?: boolean;
  /** How its last turn ended while it is idle or sleeps: asking the user, or with nothing planned left to do. */
  ending?: "asked" | "finished";
  unread?: boolean;
  /** The session that manages it, whose words count here as the user's. */
  parent?: Parent;
  cwd: string;
  /** The git repository the session works in, by its main worktree, or else its directory. */
  workspace: string;
  /** The worktree of the workspace it works in. */
  worktree: string;
  agent: string;
  /** The revision of the agent's profile the session runs with. */
  profile_revision?: string;
  started: number;
  running: boolean;
  waiting: boolean;
  /** Released to be continued elsewhere: the agent's own record goes on there. */
  released?: boolean;
  /** When it was closed; none while it is not. */
  closed?: number;
}

/** Whether its agent has ended for good, neither running nor sleeping to be woken. */
export function hasEnded(session: Pick<Session, "running" | "state">): boolean {
  return !session.running && session.state !== "sleeping";
}

/**
 * Whether it is closed, or went on elsewhere, and so is kept in the archive:
 * one that failed or was interrupted may still be waited for.
 */
export function isClosed(session: Pick<Session, "running" | "state">): boolean {
  return !session.running && (session.state === "stopped" || session.state === "released");
}

/** Whether its parent is there to deal with what it needs, so that the user need not. */
export function isTended(session: Pick<Session, "parent">): boolean {
  return session.parent?.present === true;
}

/** What can be done to a session: put to sleep or closed while it runs, closed while it rests, deleted once closed. */
export type Stage = "running" | "resting" | "closed";

export function stageOf(session: Pick<Session, "running" | "state">): Stage {
  if (session.running) return "running";
  return isClosed(session) ? "closed" : "resting";
}

/** A folder a session worked in, which the machine keeps beyond the session. */
export interface WorkedFolder {
  path: string;
  workspace: string;
  /** Empty where no session worked yet: the user added it. */
  agent: string;
  started: number;
  /** Whether the user took its workspace out of the tree. */
  hidden?: boolean;
}

/** `folders` as the sessions that worked there, for what offers sessions' folders. */
export function workedSessions(
  folders: readonly WorkedFolder[],
): Pick<Session, "cwd" | "workspace" | "worktree" | "agent" | "started">[] {
  return folders.map(({ path, agent, started }) => ({
    cwd: path,
    workspace: path,
    worktree: path,
    agent,
    started,
  }));
}

/** A session an agent kept, as the machine names it. */
export interface KeptSession {
  profile_revision?: string;
  id: string;
  title?: string;
  updated_at?: string;
}

export type SessionsReply =
  | { op: "options"; cwd: string; options: unknown | null }
  | { op: "native"; id: string; terminal: string | null }
  | { op: "sessions"; sessions: Session[]; folders?: WorkedFolder[] }
  | { op: "folder_hidden"; path: string }
  | { op: "folder_added"; path: string }
  | { op: "worktree_deleted"; path: string }
  | { op: "started"; session: Session }
  | { op: "stopped"; id: string }
  | { op: "slept"; id: string }
  | { op: "forgotten"; id: string; earlier?: string[] }
  | { op: "renamed"; session: Session }
  | { op: "moved"; session: Session }
  | { op: "seen"; id: string }
  | { op: "agents"; agents: string[]; labels?: Record<string, string>; default?: string }
  | { op: "kept"; sessions: KeptSession[] }
  | { op: "processes"; id: string; processes: SessionProcess[] }
  | { op: "process_details"; id: string; pid: number; folder?: string; ports: number[] }
  | { op: "process_stopped"; id: string; pid: number }
  | { op: "sign_in_required"; reason: string }
  | { op: "refused"; reason: string };

/** A stream that carries one JSON message per link message; a link's `Stream` is one. */
export interface JsonChannel {
  sendJson(message: unknown): Promise<void>;
  /** The next message, or `undefined` once the other side ended the stream. */
  recvJson<Message>(): Promise<Message | undefined>;
  close(): void;
}

export interface SessionsWatch {
  /** Gives the watch up; nothing more is told. */
  close(): void;
  /** Resolves once the watch is over: with the machine's reason when it refused, else null. */
  readonly ended: Promise<string | null>;
}

/** Watches the machine's sessions on `stream`, telling `seen` each list, newest first. */
export function watchSessions(
  stream: JsonChannel,
  seen: (sessions: Session[], folders: WorkedFolder[]) => void,
  viewer?: string,
): SessionsWatch {
  let closed = false;
  const watching = async (): Promise<string | null> => {
    try {
      await stream.sendJson({ op: "watch", ...(viewer === undefined ? {} : { viewer }) });
      for (;;) {
        const reply = await stream.recvJson<SessionsReply>();
        if (closed || reply === undefined) return null;
        if (reply.op === "refused") return reply.reason;
        if (reply.op === "sessions")
          seen(
            [...reply.sessions].sort(
              (a, b) => b.started - a.started || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
            ),
            reply.folders ?? [],
          );
      }
    } catch (error) {
      return closed ? null : String(error);
    } finally {
      stream.close();
    }
  };
  const ended = watching();
  return {
    close() {
      closed = true;
      stream.close();
    },
    ended,
  };
}

/** Keeps the machine's sessions told as `watchSessions` does, even when a watch is refused. */
export function keepSessions(
  open: () => JsonChannel,
  seen: (sessions: Session[], folders: WorkedFolder[]) => void,
  issue: (reason?: string) => void,
  viewer?: string,
  wait?: (ms: number, signal: AbortSignal) => Promise<void>,
): SessionsWatch {
  return keepWatch(
    (arrived) =>
      watchSessions(
        open(),
        (listed, folders) => {
          arrived();
          seen(listed, folders);
        },
        viewer,
      ),
    issue,
    "The session list ended; linking it again",
    wait,
  );
}

/**
 * `sessions` without those that ended and whose conversation goes on in a
 * later one, which its machine gives the same code.
 */
export function withoutContinued<One extends Pick<Session, "id" | "code" | "started" | "running">>(
  sessions: readonly One[],
): One[] {
  const latest = new Map<string, One>();
  for (const one of sessions) {
    if (one.code === undefined) continue;
    const other = latest.get(one.code);
    if (
      !other ||
      one.started > other.started ||
      (one.started === other.started && one.id > other.id)
    )
      latest.set(one.code, one);
  }
  return sessions.filter(
    (one) => one.running || one.code === undefined || latest.get(one.code) === one,
  );
}

const labels = new Map<string, string>();

/** Keeps the names a machine's answer to `agents` gives its agents. */
export function rememberAgentLabels(reply: SessionsReply): void {
  if (reply.op !== "agents") return;
  for (const [id, label] of Object.entries(reply.labels ?? {})) labels.set(id, label);
}

/** The name the page calls `agent` by: the one its machine gives it, else its id. */
export function agentLabel(agent: string): string {
  return labels.get(agent) ?? agent;
}

/**
 * The agents the machine names, as the start form offers them. Each may
 * continue a session it kept; one that keeps none offers none to continue.
 */
export function startAgents(reply: SessionsReply): DraftAgent[] {
  if (reply.op !== "agents") return [];
  rememberAgentLabels(reply);
  return reply.agents.map((id) => ({ id, label: agentLabel(id) }));
}

/** The agent the machine starts a session with when none is chosen; none from an older server. */
export function defaultAgent(reply: SessionsReply): string | undefined {
  return reply.op === "agents" ? reply.default : undefined;
}

/** The sessions to offer to continue, from the machine's answer to `kept`. */
export function keptChoices(reply: SessionsReply): DraftKept[] {
  if (reply.op !== "kept") return [];
  return reply.sessions.map((session) => ({
    id: session.id,
    title: session.title ?? session.id,
    ...(session.profile_revision === undefined
      ? {}
      : { profileRevision: session.profile_revision }),
  }));
}

export interface WorktreeSessions {
  worktree: string;
  sessions: Session[];
}

export interface WorkspaceSessions {
  workspace: string;
  worktrees: WorktreeSessions[];
}

/**
 * Sessions grouped by workspace, then worktree. Each group comes in the order
 * of its most recently started session, as do the sessions in it.
 */
export function sessionTree(sessions: readonly Session[]): WorkspaceSessions[] {
  const workspaces = new Map<string, Map<string, Session[]>>();
  for (const session of [...sessions].sort((a, b) => b.started - a.started)) {
    const worktrees = workspaces.get(session.workspace) ?? new Map<string, Session[]>();
    workspaces.set(session.workspace, worktrees);
    const listed = worktrees.get(session.worktree) ?? [];
    worktrees.set(session.worktree, listed);
    listed.push(session);
  }
  return [...workspaces].map(([workspace, worktrees]) => ({
    workspace,
    worktrees: [...worktrees].map(([worktree, listed]) => ({ worktree, sessions: listed })),
  }));
}

/**
 * How the tree names `worktree` under `workspace`: by its path within it, or
 * its folder's name elsewhere; nothing for the main one.
 */
export function worktreeName(workspace: string, worktree: string): string {
  if (worktree === workspace) return "";
  const from = worktree.startsWith(`${workspace}/`) ? workspace.length : worktree.lastIndexOf("/");
  return worktree.slice(from + 1);
}

/** An explicit name on the first line of the text the user sends. */
export function firstLineName(
  blocks: readonly { type: string; text?: unknown }[],
): string | undefined {
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .join("");
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  if (!first.startsWith("name:")) return undefined;
  return first.slice("name:".length).trim() || undefined;
}

/** A watched list changed the session whose starting screen is currently shown. */
export function openingChanged(
  opening: string | undefined,
  shown: string | undefined,
  state: Session["state"],
): boolean {
  return opening !== undefined && opening === shown && state !== "starting";
}
