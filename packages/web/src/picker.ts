import type { RepositoryChoices } from "./folders.ts";
import type { Session } from "./sessions.ts";

interface Place {
  key: string;
  title: string;
  cwd: string;
  detail: string;
  waiting: boolean;
}
export type PickerRow = Place &
  (
    | { kind: "session"; id: string }
    | { kind: "folder" }
    | { kind: "scratch" }
    | { kind: "clone"; target: string }
    | { kind: "query"; query: string }
  );

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

/** Lower scores keep matching characters together and near a word boundary. */
function fuzzy(needle: string, text: string): number {
  const letters = [...needle];
  const first = letters[0];
  if (!first) return 0;
  let best = Infinity;
  for (
    let start = text.indexOf(first);
    start >= 0;
    start = text.indexOf(first, start + first.length)
  ) {
    let next = start;
    let found = true;
    for (const letter of letters) {
      const at = text.indexOf(letter, next);
      if (at < 0) {
        found = false;
        break;
      }
      next = at + letter.length;
    }
    if (found) {
      const boundary = start === 0 || /[\s/_.-]/.test(text[start - 1] ?? "");
      best = Math.min(best, (next - start - needle.length) * 4 + start + (boundary ? 0 : 12));
    }
  }
  return best;
}

function stateOf(session: Session): string {
  if (session.running) return session.waiting ? "waiting" : (session.state ?? "idle");
  if (session.released) return "released";
  return !session.state || ["starting", "working", "waiting", "idle"].includes(session.state)
    ? "stopped"
    : session.state;
}

/** Matches the original identities; search normalization never changes a path. */
export function pickerRows(
  sessions: readonly Session[],
  folders: readonly string[],
  query: string,
  offered?: RepositoryChoices,
): PickerRow[] {
  const tokens = normalize(query).trim().split(/\s+/).filter(Boolean);
  const filters = tokens.filter((token) => token.startsWith("@")).map((token) => token.slice(1));
  const words = tokens.filter((token) => !token.startsWith("@"));
  const score = (...fields: string[]) => {
    const normalized = fields.map(normalize);
    return words.reduce(
      (total, word) => total + Math.min(...normalized.map((field) => fuzzy(word, field))),
      0,
    );
  };
  const rows: { row: PickerRow; score: number; group: number; started: number; order: number }[] =
    [];
  // Its detail is a description, not a name: "project" in it matches no folder's query.
  const scratchScore = score("New scratch session");
  if (!filters.length && Number.isFinite(scratchScore))
    rows.push({
      row: {
        kind: "scratch",
        key: "scratch",
        title: "New scratch session",
        cwd: "",
        detail: "Without a project",
        waiting: false,
      },
      score: scratchScore,
      group: -1,
      started: 0,
      order: 0,
    });
  for (const session of sessions) {
    const state = stateOf(session);
    if (!filters.every((filter) => (filter === "running" ? session.running : filter === state)))
      continue;
    const matched = score(
      session.title ?? "",
      session.code ?? "",
      session.id,
      session.cwd,
      session.workspace,
    );
    if (!Number.isFinite(matched)) continue;
    const waiting = state === "waiting" && session.running;
    rows.push({
      row: {
        kind: "session",
        key: `session:${session.id}`,
        id: session.id,
        title: session.title || session.code || "Session",
        cwd: session.cwd,
        detail: [session.code, session.agent, session.cwd].filter(Boolean).join("  "),
        waiting,
      },
      score: matched,
      group: waiting ? 0 : 1,
      started: session.started,
      order: rows.length,
    });
  }
  if (filters.length === 0) {
    const recent = [...sessions]
      .sort((a, b) => b.started - a.started)
      .flatMap((session) => [session.cwd, session.workspace, session.worktree]);
    for (const cwd of new Set([...recent, ...folders])) {
      if (!cwd) continue;
      const name = cwd.split("/").filter(Boolean).at(-1) ?? "/";
      const matched = score(cwd, name);
      if (!Number.isFinite(matched)) continue;
      rows.push({
        row: {
          kind: "folder",
          key: `folder:${cwd}`,
          title: name,
          cwd,
          detail: cwd,
          waiting: false,
        },
        score: matched,
        group: 2,
        started: 0,
        order: rows.length,
      });
    }
  }
  const found = rows
    .sort(
      (a, b) =>
        a.group - b.group || a.score - b.score || b.started - a.started || a.order - b.order,
    )
    .map(({ row }) => row);
  const remote: PickerRow[] =
    filters.length === 0
      ? (offered?.choices ?? []).map((choice) =>
          choice.kind === "query"
            ? {
                kind: "query",
                key: `query:${choice.query}`,
                query: choice.query,
                title: choice.title,
                cwd: "",
                detail: choice.query,
                waiting: false,
              }
            : {
                kind: "clone",
                key: `clone:${choice.target}`,
                target: choice.target,
                title: `Clone ${choice.path}`,
                cwd: "",
                detail: choice.description || "Clone with ghq in a terminal",
                waiting: false,
              },
        )
      : [];
  return offered?.handled && query.trim() !== "" && filters.length === 0
    ? remote
    : [...found, ...remote];
}

/** The picker owns session-state syntax; extensions receive repository queries. */
export function repositoryQuery(query: string): boolean {
  return !normalize(query)
    .split(/\s+/)
    .some((word) => word.startsWith("@"));
}
