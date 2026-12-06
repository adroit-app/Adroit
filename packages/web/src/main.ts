// The browser page: pairs with the machine that serves it, lists its
// sessions, and shows one in adroit-chat.

import "@adroit-app/chat-ui";
import type { StartChoice } from "@adroit-app/session-start";
import "@adroit-app/session-start";
import { linkBlobs, sessionChat } from "@next-adroit/chat";
import { connect, generateCode, generateSecret, init, type Link, pair } from "@next-adroit/link";
import { type Device, loadDevice, saveDevice } from "./device.ts";
import { changesView } from "./changes-view.ts";
import { fileTree } from "./file-tree.ts";
import { askGithub, type Github } from "./github.ts";
import { githubView } from "./github-view.ts";
import { type FileView, fileView } from "./file-view.ts";
import { chooseFolder } from "./folder-dialog.ts";
import type { FileReply } from "./folders.ts";
import { keepLinked } from "./linked.ts";
import { watchWork, type WorkWatch } from "./work.ts";
import {
  keptChoices,
  type Session,
  type SessionsReply,
  sessionTree,
  startAgents,
  type WorkspaceSessions,
  watchSessions,
  worktreeName,
} from "./sessions.ts";

const app = document.getElementById("app") as HTMLElement;

/** How many times the page has moved, so a move overtaken draws nothing. */
let moves = 0;
/** What the page shows that holds a stream, given up when it moves on. */
let showing: { close(): void } | undefined;

/** Where this page's machine links browsers: the origin that served it. */
const linkUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

async function main(): Promise<void> {
  await init();
  const device = loadDevice(localStorage) ?? (await pairDevice());
  let link: Link | undefined;
  const route = async () => {
    // Each move leaves the session shown before, and only the latest move
    // draws: one still opening when the user moves on is given up.
    const move = ++moves;
    showing?.close();
    showing = undefined;
    const current = () => move === moves;
    const id = /^#\/session\/(.+)$/.exec(location.hash)?.[1];
    if (!link) return;
    try {
      if (id) await showSession(link, decodeURIComponent(id), current);
      else await showSessions(link, current);
    } catch (error) {
      if (current()) failed(error);
    }
  };
  addEventListener("hashchange", () => void route());
  await keepLinked({
    connect: () => connect(linkUrl, device.secret, device.server),
    linked: (made) => {
      link = made;
      banner.remove();
      void route();
    },
    lost: (reason) => {
      link = undefined;
      banner.textContent = `Linking again… (${reason})`;
      document.body.prepend(banner);
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

/** Says the page is not linked, above whatever it shows meanwhile. */
const banner = element("p", { className: "banner", role: "status" });

/** Pairs a new key with the machine: the user types the code shown here on it. */
async function pairDevice(): Promise<Device> {
  const secret = generateSecret();
  const code = generateCode();
  app.className = "";
  app.replaceChildren(
    heading("Pair this browser"),
    paragraph("On the machine, run the command below and type this code:"),
    element("p", { className: "code" }, code),
    element("pre", {}, "adroit-next pair"),
  );
  const name = navigator.userAgent.includes("iPhone") ? "iPhone" : "browser";
  let server: string;
  for (;;) {
    try {
      server = await pair(linkUrl, secret, name, code);
      break;
    } catch (error) {
      // The user may open the page before pairing on the machine; the code
      // stays up and the page asks again until they do.
      if (!String(error).includes("not accepting pairing")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  const device = { secret, server };
  saveDevice(localStorage, device);
  return device;
}

async function showSessions(link: Link, current: () => boolean): Promise<void> {
  const agents = await link.ask<SessionsReply>("sessions", { op: "agents" });
  if (!current()) return;
  const start = document.createElement("adroit-session-start");
  start.agents = startAgents(agents.op === "agents" ? agents.agents : []);
  start.defaults = { agent: start.agents[0]?.id ?? null };
  start.listSessions = async (agent, cwd) =>
    keptChoices(await link.ask<SessionsReply>("sessions", { op: "kept", agent, cwd }));
  let known: Session[] = [];
  start.pickFolder = (from) =>
    chooseFolder(
      {
        list: (path, hidden) =>
          link.ask<FileReply>(
            "file",
            path === null ? { op: "list", hidden } : { op: "list", path, hidden },
          ),
        sessions: known,
        repositories: async () => {
          const reply = await link.ask<FileReply>("file", { op: "repositories" });
          return reply.op === "repositories" ? reply.paths : [];
        },
      },
      from,
    );
  // The start form is adroit-chat's and knows nothing of worktrees: the
  // name of a new one is asked beside it.
  const worktree = element("input", {
    type: "text",
    placeholder: "Leave empty to work in the folder itself",
  });
  const worktreeField = element("label", { className: "worktree" }, "New worktree ", worktree);
  start.addEventListener("start", (event) => {
    const { agent, cwd, resume } = (event as CustomEvent<StartChoice>).detail;
    const name = worktree.value.trim();
    start.starting = true;
    start.problem = null;
    void (async () => {
      const started = await link.ask<SessionsReply>("sessions", {
        op: "start",
        cwd,
        agent,
        ...(resume === null ? {} : { resume }),
        ...(name === "" ? {} : { worktree: name }),
      });
      if (!current()) return;
      start.starting = false;
      if (started.op === "started") location.hash = `#/session/${started.session.id}`;
      else if (started.op === "refused") start.problem = started.reason;
    })().catch((error) => {
      if (current()) failed(error);
    });
  });
  const list = element("ul", { className: "tree" });
  const watch = watchSessions(link.open("sessions"), (sessions) => {
    known = sessions;
    list.replaceChildren(...sessionTree(sessions).map(workspaceItem));
  });
  showing = watch;
  void watch.ended.then((reason) => {
    if (reason !== null && current()) failed(reason);
  });
  app.className = "";
  app.replaceChildren(start, worktreeField, heading("Sessions"), list);
}

function workspaceItem(group: WorkspaceSessions): HTMLElement {
  const name = group.workspace.split("/").filter(Boolean).pop() ?? group.workspace;
  const worktrees = group.worktrees.map((tree) => {
    const sessions = element(
      "ul",
      {},
      ...tree.sessions.map((session) => element("li", {}, sessionLink(session))),
    );
    const named = worktreeName(group.workspace, tree.worktree);
    return named === "" ? element("li", {}, sessions) : element("li", {}, `⎇ ${named}`, sessions);
  });
  return element(
    "li",
    {},
    element("strong", {}, name),
    " ",
    element("span", { className: "muted" }, group.workspace),
    element("ul", {}, ...worktrees),
  );
}

function sessionLink(session: Session): HTMLElement {
  const state = !session.running ? "stopped" : session.waiting ? "waiting on you" : "running";
  const within = session.cwd.startsWith(`${session.worktree}/`)
    ? `${session.cwd.slice(session.worktree.length + 1)} — `
    : "";
  return element(
    "a",
    { href: `#/session/${encodeURIComponent(session.id)}` },
    `${within}${session.agent} · ${new Date(session.started).toLocaleString()} `,
    element("span", { className: "muted" }, `(${state})`),
  );
}

async function showSession(link: Link, id: string, current: () => boolean): Promise<void> {
  const listed = await link.ask<SessionsReply>("sessions", { op: "list" });
  if (!current()) return;
  const cwd =
    listed.op === "sessions"
      ? listed.sessions.find((session) => session.id === id)?.cwd
      : undefined;
  const connection = await sessionChat(
    link.open(`session/${id}`),
    linkBlobs(() => link.open("blob"), id),
  );
  if (!current()) {
    connection.close();
    return;
  }
  const chat = document.createElement("adroit-chat");
  chat.connection = connection;
  const nav = element("nav", {}, element("a", { href: "#/" }, "← Sessions"));
  const body = element("div", { className: "body" });
  // The tree and the repository share one work stream, opened only once
  // either is first shown, and each is kept while the session is shown.
  let work: WorkWatch | undefined;
  const watch = () => {
    work ??= watchWork(link.open("work"));
    return work;
  };
  let files: ReturnType<typeof fileTree> | undefined;
  let changes: ReturnType<typeof changesView> | undefined;
  let github: Github | undefined;
  let githubPanel: ReturnType<typeof githubView> | undefined;
  // A file opened from the tree is shown in the chat's place until it is
  // closed; opening another closes the one shown.
  let view: FileView | undefined;
  const closeView = () => {
    view?.close();
    view?.element.remove();
    view = undefined;
    chat.hidden = false;
  };
  const openView = (path: string) => {
    closeView();
    view = fileView((name) => link.open(name), path, closeView);
    chat.hidden = true;
    body.append(view.element);
  };
  if (cwd !== undefined) {
    const toggle = element("button", { type: "button" }, "Files");
    toggle.addEventListener("click", () => {
      if (files === undefined) {
        files = fileTree(watch(), cwd, openView, () =>
          link.ask<FileReply>("file", { op: "find", path: cwd }),
        );
        body.prepend(files.element);
      } else if (files.element.hidden) files.show();
      else files.hide();
    });
    nav.append(toggle);
    const repository = element("button", { type: "button" }, "Changes");
    repository.addEventListener("click", () => {
      if (changes === undefined) {
        changes = changesView(watch(), cwd);
        body.append(changes.element);
      } else if (changes.element.hidden) changes.show();
      else changes.hide();
    });
    nav.append(repository);
    const onGithub = element("button", { type: "button" }, "GitHub");
    onGithub.addEventListener("click", () => {
      if (githubPanel === undefined) {
        github = askGithub(link.open("github"));
        githubPanel = githubView(github, cwd);
        body.append(githubPanel.element);
      } else if (githubPanel.element.hidden) githubPanel.show();
      else githubPanel.hide();
    });
    nav.append(onGithub);
  }
  body.append(chat);
  showing = {
    close() {
      connection.close();
      work?.close();
      github?.close();
      view?.close();
    },
  };
  app.className = "chat";
  app.replaceChildren(nav, body);
  await chat.updateComplete;
  chat.focusInput();
}

function show(message: string): void {
  app.className = "";
  app.replaceChildren(paragraph(message));
}

function failed(error: unknown): void {
  show(`Something went wrong: ${error instanceof Error ? error.message : String(error)}`);
}

function heading(text: string): HTMLElement {
  return element("h1", {}, text);
}

function paragraph(text: string): HTMLElement {
  return element("p", {}, text);
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]>,
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}

main().catch(failed);
