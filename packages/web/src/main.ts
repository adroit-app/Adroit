// The browser page: pairs with the machine that serves it, then shows its
// sessions in a tree beside the one chosen, as Adroit's window does.

import "@adroit-app/chat-ui";
import "./page.css";
import { linkBlobs, sessionChat } from "@next-adroit/chat";
import { connect, generateCode, generateSecret, init, type Link, pair } from "@next-adroit/link";
import type { RunCommand, ShowView } from "./added-view.ts";
import { type Device, loadDevice, pairingCode, saveDevice } from "./device.ts";
import { element } from "./dom.ts";
import { draftPlace, draftScreen } from "./draft.ts";
import { fileView } from "./file-view.ts";
import { chooseFolder } from "./folder-dialog.ts";
import type { FileReply } from "./folders.ts";
import { keepLinked } from "./linked.ts";
import { machineView } from "./machine-view.ts";
import { bindKeys } from "./page-keys.ts";
import { pairScreen } from "./pair-screen.ts";
import { namePrompts } from "./session-names.ts";
import { readTarget } from "./session-reading.ts";
import { type SessionScreen, sessionScreen } from "./session-screen.ts";
import {
  keptChoices,
  openingChanged,
  type Session,
  type SessionsReply,
  type SessionsWatch,
  startAgents,
  watchSessions,
} from "./sessions.ts";
import { askSettings } from "./settings.ts";
import { settingsPlace, settingsScreen } from "./settings-page.ts";
import { type Shell, shell } from "./shell.ts";
import { sidebar } from "./sidebar.ts";
import type { TerminalScreen } from "./terminal-screen.ts";
import {
  keepTerminals,
  type Terminal,
  type TerminalsReply,
  type TerminalsWatch,
  terminalId,
} from "./terminals.ts";
import { applyTheme, chatTheme, keptTheme } from "./theme.ts";
import { machineName, standing } from "./tree-rows.ts";
import { showView } from "./view-dialog.ts";
import { WindowReadings } from "./window-readings.ts";
import { addedAbout, runCommand, type StartOffer, type WorkWatch, watchWork } from "./work.ts";

const app = document.getElementById("app") as HTMLElement;

/** What the header calls the machine: the host that served the page. */
const machine = machineName(location.hostname);

/** Where this page's machine links browsers: the origin that served it. */
const linkUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

/** A screen too narrow for the sides beside the content shows one at a time. */
const narrow = matchMedia("(max-width: 760px)");

/** How many times the page has moved, so a move overtaken draws nothing. */
let moves = 0;
/** What the content shows that holds a stream, given up when it moves on. */
let showing: { close(): void } | undefined;
/** The session the content shows, told of each change to it. */
let shownSession: SessionScreen | undefined;
let shownTerminal: TerminalScreen | undefined;
let displayedConversation: ((through: number) => Promise<void>) | undefined;
let pendingRename: string | undefined;
let openingSession: string | undefined;
/** The machine's sessions, as last told. */
let sessions: Session[] = [];
let terminals: Terminal[] = [];
/** A session an extension offered, for the start screen to fill its form with once. */
let offered: StartOffer | undefined;

/** The first prompts of sessions started from a draft, each sent once its chat shows. */
const firstPrompts = new Map<string, string>();

/** The route to the start screen, where `offered` is taken. */
const NEW = "#/new";

/** Shows what a command answered, the session it offered starting on the start screen. */
const show: ShowView = (title, drawn, start) =>
  showView(
    title,
    drawn,
    start && {
      label: "Start a session on it",
      act() {
        offered = start;
        if (location.hash === NEW) dispatchEvent(new HashChangeEvent("hashchange"));
        else location.hash = NEW;
      },
    },
  );

function shownId(): string | undefined {
  const id = /^#\/session\/(.+)$/.exec(location.hash)?.[1];
  return id === undefined ? undefined : decodeURIComponent(id);
}

async function main(): Promise<void> {
  await init();
  const given = pairingCode(location.hash);
  if (given !== undefined) history.replaceState(null, "", location.pathname + location.search);
  const device = loadDevice(localStorage) ?? (await pairDevice(given));
  applyTheme(keptTheme());
  const frame = shell(localStorage);
  let link: Link | undefined;
  const readings = new WindowReadings(sessionStorage);
  const viewer = readings.viewer;
  const restoring = new Set<string>();
  const reading = new Set<string>();
  const markShownRead = () => {
    requestAnimationFrame(() => {
      const target = readTarget(
        sessions.find((one) => one.id === shownId()),
        shownSession?.conversationVisible() ?? false,
        document.visibilityState === "visible",
        document.hasFocus(),
      );
      const linked = link;
      if (!target || !linked) return;
      const key = `${target.id}:${target.through}`;
      if (reading.has(key)) return;
      const display = displayedConversation;
      if (display === undefined) return;
      reading.add(key);
      void display(target.through)
        .then(async () => {
          if (
            displayedConversation !== display ||
            shownId() !== target.id ||
            !shownSession?.conversationVisible() ||
            document.visibilityState !== "visible" ||
            !document.hasFocus()
          )
            return;
          try {
            readings.mark(target.id, target.through);
          } finally {
            await linked.ask<SessionsReply>("sessions", { op: "seen", viewer, ...target });
          }
        })
        .catch(() => {})
        .finally(() => reading.delete(key));
    });
  };
  addEventListener("focus", markShownRead);
  document.addEventListener("visibilitychange", markShownRead);
  document.addEventListener("close", markShownRead, true);
  addEventListener("resize", markShownRead);
  frame.element.addEventListener("contentvisibilitychange", markShownRead);

  const tree = sidebar(Date.now, machine, async (cwd, command) => {
    const linked = link;
    if (!linked) throw new Error("The machine is not linked");
    const from = location.hash;
    const directory = cwd ?? (await chooseDirectory(linked, sessions[0]?.worktree ?? ""));
    if (directory === null) return;
    const reply = await linked.ask<TerminalsReply>("terminals", {
      op: "start",
      cwd: directory,
      command,
      cols: 80,
      rows: 24,
    });
    if (reply.op === "refused") throw new Error(reply.reason);
    if (reply.op !== "started")
      throw new Error("The machine did not answer with the started terminal");
    terminals = [
      ...terminals.filter((terminal) => terminal.id !== reply.terminal.id),
      reply.terminal,
    ];
    tree.update(sessions, shownId(), terminals, terminalId(location.hash));
    if (location.hash === from)
      location.hash = `#/terminal/${encodeURIComponent(reply.terminal.id)}`;
  });
  frame.sidebar.append(tree.element);
  const runOnMachine: RunCommand = async (extension, id, argument) => {
    if (!link) return { op: "refused", reason: "The machine is not linked" };
    return runCommand(link.open("command"), extension, id, { kind: "machine" }, argument);
  };
  const machineAdded = machineView(frame, machine, runOnMachine, show);
  // Put away on the click rather than on the move: a link to what is
  // already shown moves nowhere, yet the user asked to see it.
  tree.element.addEventListener("click", (event) => {
    if (narrow.matches && event.target instanceof Element && event.target.closest("a"))
      frame.toggle("sidebar", false, false);
  });
  app.replaceChildren(frame.element);
  let watch: SessionsWatch | undefined;
  let terminalWatch: TerminalsWatch | undefined;
  let machineWork: WorkWatch | undefined;
  const route = async () => {
    // Each move leaves what was shown before, and only the latest move
    // draws: one still opening when the user moves on is given up.
    const move = ++moves;
    showing?.close();
    showing = undefined;
    shownSession = undefined;
    shownTerminal = undefined;
    displayedConversation = undefined;
    openingSession = undefined;
    const current = () => move === moves;
    const id = shownId();
    const terminal = terminalId(location.hash);
    tree.update(sessions, id, terminals, terminal);
    // A narrow screen opens on the tree, as a home; after that each move
    // shows what was moved to, which the tree would cover.
    if (narrow.matches) {
      frame.toggle("sidebar", move === 1 && id === undefined && terminal === undefined, false);
      frame.toggle("details", false, false);
    }
    if (!link) return;
    try {
      const settings = settingsPlace(location.hash);
      if (terminal !== undefined) {
        const linked = link;
        const { terminalScreen } = await import("./terminal-screen.ts");
        if (!current() || link !== linked) return;
        shownTerminal = terminalScreen(
          frame,
          machine,
          terminals.find((one) => one.id === terminal) ?? {
            id: terminal,
            title: null,
            cwd: null,
            running: true,
            cols: 80,
            rows: 24,
          },
          linked.open(`terminal/${terminal}`),
          async () => {
            const reply = await linked.ask<TerminalsReply>("terminals", {
              op: "stop",
              id: terminal,
            });
            if (reply.op === "refused") throw new Error(reply.reason);
            if (reply.op !== "stopped")
              throw new Error("The machine did not confirm that the terminal stopped");
          },
        );
        showing = shownTerminal;
      } else if (id) {
        await showSession(frame, link, id, current, markShownRead);
        if (current()) {
          if (
            id !== undefined &&
            openingSession === id &&
            sessions.some((one) => one.id === id && one.state !== "starting")
          )
            void route();
          else markShownRead();
        }
      } else if (settings !== undefined) {
        const linked = link;
        settingsScreen(frame, settings, {
          machine,
          ask: (request) => askSettings(linked.open("settings"), request),
        });
      } else await showDraft(frame, link, current);
    } catch (error) {
      if (current()) failed(frame, error);
    }
  };
  addEventListener("hashchange", () => void route());
  bindKeys(frame, {
    waiting(step) {
      const waiting = sessions.filter((session) => session.waiting);
      if (waiting.length === 0) return;
      const at = waiting.findIndex((session) => session.id === shownId());
      const next =
        at < 0
          ? step > 0
            ? 0
            : waiting.length - 1
          : (at + step + waiting.length) % waiting.length;
      const session = waiting[next];
      if (session) location.hash = `#/session/${encodeURIComponent(session.id)}`;
    },
    draft() {
      location.hash = NEW;
    },
    rename(id) {
      const target = id ?? shownId();
      if (target === undefined) return;
      if (target !== shownId()) {
        pendingRename = target;
        location.hash = `#/session/${encodeURIComponent(target)}`;
      } else if (shownSession !== undefined) shownSession.rename();
      else pendingRename = target;
    },
  });
  await keepLinked({
    connect: () => connect(linkUrl, device.secret, device.server),
    linked: (made) => {
      link = made;
      banner.remove();
      watch?.close();
      watch = watchSessions(
        made.open("sessions"),
        (listed) => {
          readings.retain(listed.map((session) => session.id));
          // A new page restores positions this window already displayed.
          for (const session of listed) {
            const through = Math.min(readings.through(session.id), session.completed ?? 0);
            if (!session.unread || through === 0) continue;
            const key = `${session.id}:${through}`;
            if (restoring.has(key)) continue;
            restoring.add(key);
            void made
              .ask<SessionsReply>("sessions", { op: "seen", viewer, id: session.id, through })
              .catch(() => {})
              .finally(() => restoring.delete(key));
          }
          sessions = listed.map((session) => readings.apply(session));
          const id = shownId();
          tree.update(sessions, id, terminals, terminalId(location.hash));
          frame.standing(standing(sessions));
          const session = sessions.find((one) => one.id === id);
          if (session !== undefined) shownSession?.update(session);
          if (openingChanged(openingSession, id, session?.state) && shownSession === undefined)
            void route();
          markShownRead();
        },
        viewer,
      );
      terminalWatch?.close();
      tree.error();
      terminalWatch = keepTerminals(
        () => made.open("terminals"),
        (listed) => {
          terminals = listed;
          const id = terminalId(location.hash);
          tree.update(sessions, shownId(), terminals, id);
          const current = terminals.find((one) => one.id === id);
          if (current) shownTerminal?.update(current);
        },
        (reason) => tree.error(reason),
      );
      machineWork?.close();
      machineAdded.update([]);
      machineWork = watchWork(made.open("work"));
      machineWork.look({ subjects: [{ kind: "machine" }], client: "web" });
      machineWork.watch((work) => machineAdded.update(addedAbout(work, { kind: "machine" })));
      const watched = watch;
      void watched.ended.then((reason) => {
        if (reason !== null && watch === watched) failed(frame, reason);
      });
      void route();
    },
    lost: (reason) => {
      link = undefined;
      terminalWatch?.close();
      terminalWatch = undefined;
      machineWork?.close();
      machineWork = undefined;
      machineAdded.update([]);
      banner.textContent = `Linking again… (${reason})`;
      document.body.prepend(banner);
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

/** Says the page is not linked, above whatever it shows meanwhile. */
const banner = element("p", { className: "banner", role: "status" });

/**
 * Pairs a new key with the machine: with `given`, the code the machine put in
 * the page's address, or else with one shown here for the user to type on it.
 */
async function pairDevice(given: string | undefined): Promise<Device> {
  const secret = generateSecret();
  const code = given ?? generateCode();
  app.replaceChildren(pairScreen(given === undefined ? code : undefined));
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

async function showDraft(frame: Shell, link: Link, current: () => boolean): Promise<void> {
  const agents = await link.ask<SessionsReply>("sessions", { op: "agents" });
  if (!current()) return;
  const offer = offered;
  offered = undefined;
  const recent = [...sessions].sort((a, b) => b.started - a.started)[0];
  draftScreen(frame, {
    machine,
    agents: startAgents(agents.op === "agents" ? agents.agents : []),
    cwd: offer?.cwd ?? draftPlace(location.hash) ?? recent?.workspace ?? "",
    worktree: offer?.worktree ?? "",
    kept: async (agent, cwd) =>
      keptChoices(await link.ask<SessionsReply>("sessions", { op: "kept", agent, cwd })),
    choose: (from) => chooseDirectory(link, from),
    start: async ({ cwd, agent, worktree, resume, prompt }) => {
      const started = await link.ask<SessionsReply>("sessions", {
        op: "start",
        cwd,
        agent,
        ...(resume === undefined ? {} : { resume }),
        ...(worktree === "" ? {} : { worktree }),
        // What it was offered on holds for the folder and the name offered.
        ...(offer?.from !== undefined && cwd === offer.cwd && worktree === offer.worktree
          ? { from: offer.from }
          : {}),
      });
      if (started.op === "refused") return started.reason;
      if (started.op !== "started") return "The machine answered something else";
      if (prompt !== "") firstPrompts.set(started.session.id, prompt);
      if (current()) location.hash = `#/session/${encodeURIComponent(started.session.id)}`;
      return undefined;
    },
  });
}

function chooseDirectory(link: Link, from: string): Promise<string | null> {
  return chooseFolder(
    {
      list: (path, hidden) =>
        link.ask<FileReply>(
          "file",
          path === null ? { op: "list", hidden } : { op: "list", path, hidden },
        ),
      sessions,
      repositories: async () => {
        const reply = await link.ask<FileReply>("file", { op: "repositories" });
        return reply.op === "repositories" ? reply.paths : [];
      },
    },
    from,
  );
}

async function showSession(
  frame: Shell,
  link: Link,
  id: string,
  current: () => boolean,
  shown: () => void,
): Promise<void> {
  let session = sessions.find((one) => one.id === id);
  if (session === undefined) {
    const listed = await link.ask<SessionsReply>("sessions", { op: "list" });
    if (!current()) return;
    session = listed.op === "sessions" ? listed.sessions.find((one) => one.id === id) : undefined;
  }
  if (session === undefined) return failed(frame, `No session ${id} on this machine`);
  if (session.state === "starting") {
    openingSession = id;
    frame.center.replaceChildren(
      element(
        "div",
        { className: "center-content note-page", role: "status" },
        "Starting the agent…",
      ),
    );
    return;
  }
  const connection = await sessionChat(
    link.open(`session/${id}`),
    linkBlobs(() => link.open("blob"), id),
  );
  if (!current()) {
    connection.close();
    return;
  }
  // The sessions watch may have told more of it while the chat connected.
  session = sessions.find((one) => one.id === id) ?? session;
  const chat = document.createElement("adroit-chat");
  const renameSession = async (title: string) => {
    const reply = await link.ask<SessionsReply>("sessions", { op: "rename", id, title });
    if (reply.op === "refused") throw new Error(reply.reason);
  };
  chat.connection = {
    ...connection,
    prompt: namePrompts(connection.prompt, renameSession, (error) => {
      if (current()) show("Could not save the session name", element("p", {}, String(error)));
    }),
  };
  const theme = chatTheme();
  if (theme !== undefined) chat.theme = theme;
  const cwd = session.cwd;
  const screen = sessionScreen(frame, machine, {
    session,
    chat,
    work: () => watchWork(link.open("work")),
    find: () => link.ask<FileReply>("file", { op: "find", path: cwd }),
    openFile: (path, closed) => fileView((name) => link.open(name), path, closed),
    run: (subject, extension, id, argument) =>
      runCommand(link.open("command"), extension, id, subject, argument),
    show,
    rename: renameSession,
    shown,
    stop: async () => {
      const reply = await link.ask<SessionsReply>("sessions", { op: "stop", id });
      if (reply.op === "refused") throw new Error(reply.reason);
    },
    resume: async () => {
      const reply = await link.ask<SessionsReply>("sessions", {
        op: "resume",
        id,
      });
      if (reply.op === "refused") throw new Error(reply.reason);
      if (reply.op === "started" && current())
        location.hash = `#/session/${encodeURIComponent(reply.session.id)}`;
    },
  });
  if (narrow.matches) frame.toggle("details", false, false);
  shownSession = screen;
  showing = {
    close() {
      connection.close();
      screen.close();
    },
  };
  await chat.updateComplete;
  if (!current()) return;
  displayedConversation = async (through) => {
    await connection.displayed(through);
    await chat.updateComplete;
  };
  const first = firstPrompts.get(id);
  if (first !== undefined) {
    firstPrompts.delete(id);
    chat.send(first);
  }
  if (pendingRename === id) {
    pendingRename = undefined;
    screen.rename();
  } else if (!connection.readOnly) chat.focusInput();
}

function failed(frame: Shell, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  frame.center.replaceChildren(
    element(
      "div",
      { className: "center-content note-page" },
      element("p", { className: "problem" }, `Something went wrong: ${message}`),
    ),
  );
  frame.describes(false);
}

main().catch((error) => {
  app.replaceChildren(
    element("p", { className: "problem" }, `Something went wrong: ${String(error)}`),
  );
});
