// A machine the stories show in place of a real one: its sessions, its
// files, its repository and a conversation, all answered at once.

import type { FileReply } from "../src/folders.ts";
import type { ByteChannel } from "../src/opened.ts";
import { rememberAgentLabels, type Session } from "../src/sessions.ts";
import type {
  Added,
  Commit,
  BranchFile,
  DiffLine,
  Folder,
  GaugesView,
  Repository,
  Sight,
  TreeItem,
  Work,
  WorkWatch,
} from "../src/work.ts";

/** The moment the stories are drawn at, so a time reads the same each time. */
export const NOW = new Date(2026, 11, 7, 15, 0).getTime();

const HOUR = 3_600_000;

// Reset times are read against the clock the gauges are drawn by, so that
// they read as times ahead rather than as passed.

/** What adroit.usage-limits says of Claude Code's account. */
export const CLAUDE_LIMITS: GaugesView = {
  as: "gauges",
  gauges: [
    {
      id: "session",
      label: "Session",
      percent: 12,
      tone: "ok",
      resets_at: Date.now() + 2 * HOUR + 40 * 60_000,
    },
    { id: "week", label: "Week", percent: 75, tone: "warn", resets_at: Date.now() + 76 * HOUR },
    {
      id: "week-opus",
      label: "Week · Opus",
      percent: 31,
      tone: "ok",
      resets_at: Date.now() + 76 * HOUR,
    },
  ],
  link: "https://claude.ai/settings/usage",
};
/** What adroit.resources, adroit.usage-limits and an extension of someone else's add about the machine. */
export const ADDED: Added[] = [
  {
    extension: "adroit.resources",
    subject: { kind: "machine" },
    contributions: [
      {
        kind: "status",
        id: "cpu",
        title: "CPU",
        text: "42%",
        note: "Apple M4 Max · 16 threads",
        level: 0.42,
        tone: "ok",
        icon: "processor",
      },
      {
        kind: "status",
        id: "gpu",
        title: "GPU",
        text: "32%",
        note: "Apple M4 Max",
        icon: "graphics",
        level: 0.32,
        tone: "ok",
      },
      {
        kind: "status",
        id: "memory",
        title: "Memory",
        text: "92%",
        note: "58.9 / 64.0 GiB",
        icon: "memory",
        level: 0.92,
        tone: "warn",
      },
      {
        kind: "status",
        id: "storage",
        title: "Storage",
        text: "60%",
        note: "558.8 / 931.5 GiB",
        icon: "storage",
        level: 0.6,
        tone: "ok",
      },
    ],
  },
  {
    extension: "adroit.usage-limits",
    subject: { kind: "machine" },
    contributions: [
      {
        kind: "details",
        id: "limits",
        title: "Usage limits",
        view: {
          as: "sections",
          sections: [
            { title: "Claude Code", text: "/Users/me/.claude", view: CLAUDE_LIMITS },
            {
              title: "Codex",
              text: "/Users/me/.codex",
              view: {
                as: "gauges",
                gauges: [
                  {
                    id: "week",
                    label: "Week",
                    percent: 1,
                    tone: "ok",
                    resets_at: Date.now() + 164 * HOUR,
                  },
                ],
                link: "https://chatgpt.com/settings/usage",
              },
            },
            {
              title: "Gemini",
              view: {
                as: "tree",
                items: [
                  {
                    label: "Could not read its limits",
                    muted: true,
                    mark: { icon: "warning", tone: "warn", title: "Codex is not signed in" },
                  },
                ],
              },
            },
          ],
        },
      },
      { kind: "command", id: "refresh", title: "Read the limits again", icon: "refresh" },
    ],
  },
  {
    extension: "example.disk",
    subject: { kind: "machine" },
    contributions: [
      { kind: "command", id: "clean", title: "Clean caches" },
      {
        kind: "details",
        id: "largest",
        title: "Largest folders",
        view: { as: "text", text: "12.4 GB  ~/Library/Caches\n 8.1 GB  ~/src/next-Adroit/target" },
      },
      {
        kind: "details",
        id: "by-kind",
        title: "By kind",
        view: {
          as: "tree",
          items: [
            { label: "Caches", text: "14.2 GB", items: [{ label: "Xcode", text: "9.8 GB" }] },
            {
              label: "Builds",
              text: "8.1 GB",
              command: { id: "show", argument: { folder: "target" } },
            },
          ],
        },
      },
    ],
  },
];

export const ROOT = "/Users/me/src/next-Adroit";

/** The pull request opened from the branch the worktree is on. */
const LOGIN_PULL: TreeItem = {
  label: "#12 Fix the login",
  text: "alice · 2026-12-06",
  icon: "pull-request",
  badges: [{ text: "bug", color: "#d73a4a" }],
  mark: { icon: "x", tone: "fail", title: "1 failed, 3 passed" },
  command: { id: "open", argument: { listing: "pulls", number: 12 } },
};

/** What extensions add about a worktree. */
const WORKTREE_ADDED: Added[] = [
  {
    extension: "adroit.github",
    subject: { kind: "worktree", path: ROOT },
    contributions: [
      { kind: "status", id: "open", title: "GitHub", text: "2 pull requests, 1 issue" },
      { kind: "command", id: "refresh", title: "Ask GitHub again", icon: "refresh" },
      {
        kind: "details",
        id: "branch",
        title: "This branch",
        view: { as: "tree", items: [LOGIN_PULL] },
      },
      {
        kind: "details",
        id: "pulls",
        title: "Pull requests",
        view: {
          as: "tree",
          items: [
            LOGIN_PULL,
            {
              label: "#9 Draw the meters",
              text: "bob · 2026-12-02 · draft",
              icon: "pull-request-draft",
              muted: true,
              badges: [
                { text: "ui", color: "#a2eeef" },
                { text: "needs design", color: "#d876e3" },
                { text: "good first issue", color: "#7057ff" },
              ],
              mark: { icon: "running", tone: "warn", title: "2 running" },
              command: { id: "open", argument: { listing: "pulls", number: 9 } },
            },
          ],
        },
      },
      {
        kind: "details",
        id: "issues",
        title: "Issues",
        view: {
          as: "tree",
          items: [
            {
              label: "#7 The tree forgets what was folded",
              text: "carol · 2026-12-05",
              icon: "issue",
              command: { id: "open", argument: { listing: "issues", number: 7 } },
            },
          ],
        },
      },
    ],
  },
];

rememberAgentLabels({
  op: "agents",
  agents: ["claude", "codex"],
  labels: { claude: "Claude Code", codex: "Codex" },
});

export const SESSIONS: Session[] = [
  {
    id: "s-wait",
    title: "Fix the expired login token",
    code: "k7f3",
    cwd: ROOT,
    workspace: ROOT,
    worktree: ROOT,
    agent: "claude",
    started: NOW - HOUR,
    running: true,
    waiting: true,
  },
  {
    id: "s-run",
    title: "Redesign the settings page",
    code: "m2pq",
    cwd: `${ROOT}/.claude/worktrees/redesign`,
    workspace: ROOT,
    worktree: `${ROOT}/.claude/worktrees/redesign`,
    agent: "codex",
    started: NOW - 2 * HOUR,
    running: true,
    waiting: false,
  },
  {
    id: "s-web",
    title: "Draw Markdown in the file view",
    code: "r5tn",
    cwd: `${ROOT}/packages/web`,
    workspace: ROOT,
    worktree: ROOT,
    agent: "claude",
    started: NOW - 3 * HOUR,
    running: false,
    waiting: false,
  },
  {
    id: "s-chat",
    title: "Scroll to a row",
    code: "m4h2",
    cwd: "/Users/me/src/adroit-chat",
    workspace: "/Users/me/src/adroit-chat",
    worktree: "/Users/me/src/adroit-chat",
    agent: "claude",
    started: NOW - 50 * HOUR,
    running: false,
    waiting: false,
    released: true,
  },
];

const FOLDERS: Record<string, Array<[string, boolean]>> = {
  [ROOT]: [
    [".github", true],
    ["crates", true],
    ["docs", true],
    ["packages", true],
    [".gitignore", false],
    ["Cargo.toml", false],
    ["README.md", false],
    ["justfile", false],
  ],
  [`${ROOT}/packages`]: [
    ["chat", true],
    ["link", true],
    ["web", true],
  ],
  [`${ROOT}/packages/web`]: [
    ["src", true],
    ["stories", true],
    ["index.html", false],
    ["package.json", false],
  ],
};

const COMMITS: Commit[] = [
  ["kqvxnmzs", "web: lay the page out as Adroit's window", "2 minutes ago", true, false, []],
  [
    "utprnstl",
    "sessions: leave the stale socket of a test to a process that has gone",
    "1 hour ago",
    false,
    false,
    [],
  ],
  [
    "ukukwwlt",
    "sessions, app: give an agent acp-adapter serves a program, model and mode",
    "3 hours ago",
    false,
    false,
    ["main"],
  ],
  ["vlzzswnv", "web: draw a Markdown file in the file view", "yesterday", false, false, []],
  ["xzxuolxl", "", "2 days ago", false, true, []],
].map(([short, subject, when, current, empty, bookmarks], at) => ({
  id: `${short}0000`,
  short: short as string,
  subject: subject as string,
  when: when as string,
  node: "",
  parents: [],
  current: current as boolean,
  empty: empty as boolean,
  conflict: false,
  landed: at >= 2,
  bookmarks: bookmarks as string[],
}));

const DIFF: DiffLine[] = [
  { kind: "file", text: "packages/web/src/page.css" },
  { kind: "hunk", text: "@@ -1,6 +1,9 @@" },
  { kind: "removed", text: "-body { background: #f6f7fb; }" },
  { kind: "added", text: "+body {" },
  { kind: "added", text: "+  font: 13px / 1.5 var(--sans);" },
  { kind: "added", text: "+  background: var(--ground);" },
  { kind: "added", text: "+}" },
  { kind: "context", text: " main {" },
];

const BRANCH_FILES: BranchFile[] = [
  { status: "M", path: "packages/web/src/page.css", lines: { added: 34, removed: 12 } },
  { status: "M", path: "packages/web/src/main.ts", lines: { added: 8, removed: 3 } },
  { status: "A", path: "packages/web/src/shell.ts", lines: { added: 61, removed: 0 } },
  { status: "D", path: "packages/web/src/frame.ts", lines: { added: 0, removed: 40 } },
  { status: "M", path: "docs/shot.png" },
];

function repository(sight: Sight): Repository | undefined {
  const asked = sight.repository;
  if (asked === undefined) return undefined;
  const base = { path: asked.path, look: asked.look, root: ROOT, vcs: "jj" as const };
  switch (asked.look.at) {
    case "log":
      return { ...base, shown: { state: "log", commits: COMMITS } };
    case "diff":
    case "branch_diff":
      return { ...base, shown: { state: "diff", lines: DIFF } };
    case "branch":
      return { ...base, shown: { state: "branch", names: ["fix-login"], files: BRANCH_FILES } };
    case "files":
      return {
        ...base,
        ...(asked.look.rev === undefined
          ? {}
          : {
              revision: {
                id: asked.look.rev,
                short: asked.look.rev.slice(0, 8),
                description:
                  "web: draw a Markdown file in the file view\n\nA README read as its source is hard to follow.",
              },
            }),
        shown: {
          state: "files",
          changes: [
            { status: " M", path: "packages/web/src/page.css" },
            { status: " M", path: "packages/web/src/main.ts" },
            { status: "??", path: "packages/web/src/shell.ts" },
            { status: "??", path: "packages/web/stories/page.stories.ts" },
          ],
        },
      };
  }
}

/** A work stream that shows at once what the page looks at. */
export function fakeWork(): WorkWatch {
  let sight: Sight = { folders: [] };
  const watchers = new Set<(work: Work) => void>();
  const tell = () => {
    const folders = new Map<string, Folder>();
    for (const path of sight.folders)
      folders.set(path, {
        state: "listed",
        entries: (FOLDERS[path] ?? []).map(([name, directory]) => ({ name, directory })),
        truncated: false,
      });
    const shown = repository(sight);
    const work: Work = shown === undefined ? { folders } : { folders, repository: shown };
    const worktree = sight.subjects?.find((subject) => subject.kind === "worktree");
    if (worktree !== undefined)
      work.added = new Map(
        WORKTREE_ADDED.map((added) => [added.extension, { ...added, subject: worktree }]),
      );
    const account = sight.subjects?.find((subject) => subject.kind === "account");
    if (sight.subjects?.some((subject) => subject.kind === "machine"))
      work.added = new Map(ADDED.map((added) => [added.extension, added]));
    if (account !== undefined)
      work.added = new Map([
        [
          "adroit.usage-limits",
          {
            extension: "adroit.usage-limits",
            subject: account,
            contributions: [
              { kind: "details", id: "limits", title: "Usage limits", view: CLAUDE_LIMITS },
            ],
          },
        ],
      ]);
    for (const seen of watchers) seen(work);
  };
  return {
    look(part) {
      sight = { ...sight, ...part };
      queueMicrotask(tell);
    },
    watch(seen) {
      watchers.add(seen);
      return () => watchers.delete(seen);
    },
    close() {},
    ended: new Promise(() => {}),
  };
}

/** The files of the repository, as `find` lists them. */
export async function fakeFind(): Promise<FileReply> {
  return {
    op: "found",
    root: ROOT,
    files: [
      "README.md",
      "Cargo.toml",
      "packages/web/src/main.ts",
      "packages/web/src/page.css",
      "packages/web/src/shell.ts",
    ],
    truncated: false,
  };
}

export const README = `# Adroit

Drive any coding agent over ACP, from the desktop or a browser, a phone's included.

## How it is built

- **Test first.** Red, green, refactor.
- **Each layer holds one thing.**

| Layer | Holds |
| --- | --- |
| \`docs/concept.md\` | what this is and for whom |
| \`docs/adr/\` | one decision and why it was made |

\`\`\`sh
just ci
\`\`\`
`;

/** The streams a file is opened and read on, holding `text` as `mimeType`. */
export function fakeFileStreams(
  text: string,
  mimeType = "text/markdown",
): (name: string) => ByteChannel {
  const bytes = new TextEncoder().encode(text);
  return (name) => {
    const replies: unknown[] = [];
    const pieces: Uint8Array[] = [];
    return {
      async sendJson(message) {
        const asked = message as { op: string; start?: number; end?: number };
        if (name === "file")
          replies.push({
            op: "opened",
            ticket: "t",
            name: "README.md",
            mime_type: mimeType,
            size: bytes.length,
          });
        else {
          const start = asked.start ?? 0;
          const part = bytes.slice(start, Math.min(asked.end ?? bytes.length, bytes.length));
          replies.push({
            op: "part",
            mime_type: mimeType,
            start,
            size: part.length,
            total: bytes.length,
          });
          pieces.push(part);
        }
      },
      async recvJson<Message>() {
        return replies.shift() as Message | undefined;
      },
      async recv() {
        return pieces.shift();
      },
      finish() {},
      close() {},
    };
  };
}

type Connection = NonNullable<HTMLElementTagNameMap["adroit-chat"]["connection"]>;
type Update = Parameters<Parameters<Connection["connect"]>[0]["sessionUpdate"]>[0];

/** What an agent reports about a conversation besides its messages, for the details. */
export const REPORTED: Update[] = [
  {
    sessionId: "s",
    update: {
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          type: "select",
          configId: "mode",
          name: "Mode",
          category: "mode",
          currentValue: "auto",
          options: [
            { value: "auto", name: "Auto" },
            { value: "plan", name: "Plan" },
            { value: "accept", name: "Accept edits" },
          ],
        },
        {
          type: "select",
          configId: "model",
          name: "Model",
          category: "model",
          currentValue: "opus",
          options: [
            { value: "sonnet", name: "Sonnet" },
            { value: "opus", name: "Opus" },
          ],
        },
        {
          type: "select",
          configId: "effort",
          name: "Effort",
          category: "thought_level",
          currentValue: "medium",
          options: [
            { value: "low", name: "low" },
            { value: "medium", name: "medium" },
            { value: "high", name: "high" },
          ],
        },
      ],
    },
  },
  {
    sessionId: "s",
    update: {
      sessionUpdate: "usage_update",
      used: 61_400,
      size: 200_000,
      cost: { amount: 0.84, currency: "USD" },
    },
  },
  {
    sessionId: "s",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: "m4",
      content: {
        type: "text",
        text: "The tokens come from https://github.com/EdenEast/nightfox.nvim.",
      },
    },
  },
];

/** A conversation already under way, as the agent replays it. */
export function fakeConversation(more: Update[] = [], asks = false): Connection {
  const user = (text: string): Update => ({
    sessionId: "s",
    update: {
      sessionUpdate: "user_message_chunk",
      messageId: "m1",
      content: { type: "text", text },
    },
  });
  const agent = (text: string): Update => ({
    sessionId: "s",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: "m2",
      content: { type: "text", text },
    },
  });
  return {
    sessionId: "s",
    async prompt() {
      return { stopReason: "end_turn", messageId: "m3" };
    },
    async cancel() {},
    connect(client) {
      queueMicrotask(() => {
        client.sessionUpdate(
          user("The page looks nothing like Adroit. Lay it out as Adroit's window."),
        );
        client.sessionUpdate(
          agent(
            "Adroit draws a **tree** of sessions, the **content**, and the **details** beside it, each a panel on the ground. I'll take its tokens and rules, and draw the page the same way.",
          ),
        );
        for (const update of more) client.sessionUpdate(update);
        if (asks)
          void client
            .requestPermission({
              sessionId: "s",
              title: "Push the branch",
              subject: { type: "command", command: "git push origin fix-login", cwd: ROOT },
              options: [
                { optionId: "yes", name: "Allow once", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            })
            .catch(() => {});
      });
      return () => {};
    },
  };
}
