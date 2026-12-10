// The browser page: pairs with the machine that serves it, then shows its
// sessions in a tree beside the one chosen, as Adroit's window does.

import "@adroit-app/chat-ui";
import "./page.css";
import { linkBlobs, sessionChat } from "@next-adroit/chat";
import { connect, generateCode, generateSecret, init, type Link, pair } from "@next-adroit/link";
import type { RunCommand, ShowView } from "./added-view.ts";
import { noteTerminalInput, relayReply } from "./relays.ts";
import { relayReview } from "./relay-review.ts";
import { requestPolicy } from "./requests.ts";
import { readCorrespondence, readImportedHistory } from "./correspondence.ts";
import { type ContentView, content } from "./content.ts";
import { type Device, loadDevice, pairingCode, saveDevice } from "./device.ts";
import { element } from "./dom.ts";
import { draftPlace, draftScreen } from "./draft.ts";
import { fileView } from "./file-view.ts";
import { chooseFolder } from "./folder-dialog.ts";
import type { FilePlaces, FileReply } from "./folders.ts";
import type { ClipHolder } from "./file-operations.ts";
import { InitialPrompts } from "./initial-prompts.ts";
import { keepLinked } from "./linked.ts";
import { machineView } from "./machine-view.ts";
import { nativeSession } from "./native-session.ts";
import { bindKeys } from "./page-keys.ts";
import { pairScreen } from "./pair-screen.ts";
import { PeerStarts } from "./peer-starts.ts";
import { showPicker } from "./picker-dialog.ts";
import { namePrompts } from "./session-names.ts";
import { readTarget } from "./session-reading.ts";
import { type SessionScreen, sessionScreen } from "./session-screen.ts";
import {
  keptChoices,
  type Session,
  type SessionsReply,
  type SessionsWatch,
  startAgents,
  watchSessions,
} from "./sessions.ts";
import { askSettings } from "./settings.ts";
import { settingsPlace, settingsScreen, refreshSettings } from "./settings-page.ts";
import { askProfiles } from "./profiles.ts";
import { bindPromptDraft, PromptDrafts } from "./prompt-drafts.ts";
import { ConversationWatch } from "./digest.ts";
import { type Shell, shell } from "./shell.ts";
import { newSessionHref, sidebar } from "./sidebar.ts";
import {
  keepTerminals,
  type Terminal,
  type TerminalsReply,
  type TerminalsWatch,
  terminalId,
} from "./terminals.ts";
import { applyFont, applyTheme, chatTheme, keptTheme } from "./theme.ts";
import { useKeys } from "./kept-keys.ts";
import { machineName, standing } from "./tree-rows.ts";
import { showView } from "./view-dialog.ts";
import { readTimeline } from "./timeline.ts";
import { WindowReadings } from "./window-readings.ts";
import { addedAbout, runCommand, type StartOffer, type WorkWatch, watchWork } from "./work.ts";

const app = document.getElementById("app") as HTMLElement;

/** What the header calls the machine: the host that served the page. */
const machine = machineName(location.hostname);
const promptDrafts = new PromptDrafts(localStorage);

/** Where this page's machine links browsers: the origin that served it. */
const linkUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

/** A screen too narrow for the sides beside the content shows one at a time. */
const narrow = matchMedia("(max-width: 760px)");

/** How many times the page has moved, so a move overtaken draws nothing. */
let moves = 0;
/** The session the content shows, told of each change to it. */
let shownSession: SessionScreen | undefined;

let pendingRename: string | undefined;
/** The machine's sessions, as last told. */
let sessions: Session[] = [];
let terminals: Terminal[] = [];
/** A session an extension offered, for the start screen to fill its form with once. */
let offered: StartOffer | undefined;
const draftOffers = new Map<string, StartOffer>();

/** First prompts await host readiness independently of the visible tabs. */
const firstPrompts = new InitialPrompts();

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

// How much of its split a step of `window.wider` and its kind gives the window.
const RESIZE_STEP = 0.05;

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
  applyFont();
  useKeys();
  const frame = shell(localStorage);
  let link: Link | undefined;
  let relayNotices: ReturnType<typeof relayReview> | undefined;
  const sendInitial = (listed: Session[]) => {
    const linked = link;
    if (!linked) return;
    void firstPrompts.flush(
      listed.filter((one) => one.state !== "starting").map((one) => one.id),
      async (id, text, key) => {
        const chat = await sessionChat(linked.open(`session/${id}`));
        try {
          const send = namePrompts(
            chat.prompt,
            async (title) => {
              const reply = await linked.ask<SessionsReply>("sessions", {
                op: "rename",
                id,
                title,
              });
              if (reply.op === "refused") throw new Error(reply.reason);
            },
            (error) => tree.error(String(error)),
          );
          await send({ prompt: [{ type: "text", text }], idempotencyKey: key });
        } finally {
          chat.close();
        }
      },
      (error) => tree.error(`Could not send the first prompt: ${String(error)}`),
    );
  };
  const readings = new WindowReadings(sessionStorage);
  const viewer = readings.viewer;
  const restoring = new Set<string>();
  const reading = new Set<string>();
  const markShownRead = () => {
    requestAnimationFrame(() =>
      contents.each((resource, view) => {
        if (resource.kind !== "session" || !view.displayed) return;
        const target = readTarget(
          sessions.find((one) => one.id === resource.id),
          view.session?.conversationVisible() ?? false,
          document.visibilityState === "visible",
          document.hasFocus(),
        );
        const linked = link;
        if (!target || !linked) return;
        const key = `${target.id}:${target.through}`;
        if (reading.has(key)) return;
        reading.add(key);
        void view
          .displayed(target.through)
          .then(async () => {
            let mounted = false;
            contents.each((_resource, current) => {
              if (current === view) mounted = true;
            });
            if (
              !mounted ||
              link !== linked ||
              !view.session?.conversationVisible() ||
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
      }),
    );
  };
  // Set until the new session's draft is drawn to take the keys to its kept conversations.
  let resuming = false;
  const contents = content(frame, {
    keep: localStorage,
    key: `adroit.layout.${device.server}`,
    label(resource) {
      if (resource.kind === "session") {
        const one = sessions.find((session) => session.id === resource.id);
        return one?.title ?? one?.code ?? "Session";
      }
      if (resource.kind === "terminal") {
        const one = terminals.find((terminal) => terminal.id === resource.id);
        return one?.title ?? "Terminal";
      }
      return resource.kind === "file"
        ? (resource.path.split("/").at(-1) ?? resource.path)
        : "New session";
    },
    selected(resource, view) {
      shownSession = view?.session;
      if (
        view?.waiting &&
        resource?.kind === "session" &&
        sessions.some((one) => one.id === resource.id && one.state !== "starting")
      )
        queueMicrotask(() => {
          contents.each((one, current, paneId) => {
            if (one.kind === "session" && one.id === resource.id && current === view)
              contents.retry(paneId);
          });
        });
      const hash =
        resource?.kind === "session"
          ? `#/session/${encodeURIComponent(resource.id)}`
          : resource?.kind === "terminal"
            ? `#/terminal/${encodeURIComponent(resource.id)}`
            : resource?.kind === "draft"
              ? resource.id
              : "#/";
      if (hash && location.hash !== hash) history.replaceState(null, "", hash);
      tree.update(sessions, shownId(), terminals, terminalId(location.hash));
      markShownRead();
    },
    async mount(resource, pane, alive, focused) {
      const linked = link;
      if (!linked) return;
      if (resource.machine !== device.server) {
        failed(pane, "This resource belongs to another machine");
        return;
      }
      const current = () => alive() && link === linked;
      if (resource.kind === "session")
        return showSession(
          pane,
          linked,
          resource.id,
          current,
          markShownRead,
          focused,
          (path) => contents.open({ kind: "file", machine: device.server, path }),
          (session) =>
            contents.retarget(pane.center, {
              kind: "session",
              machine: device.server,
              id: session.id,
            }),
          (id) => relayNotices?.review(id),
        );
      if (resource.kind === "terminal") {
        const { terminalScreen } = await import("./terminal-screen.ts");
        if (!current()) return;
        const screen = terminalScreen(
          pane,
          machine,
          terminals.find((one) => one.id === resource.id) ?? {
            id: resource.id,
            title: null,
            cwd: null,
            running: true,
            cols: 80,
            rows: 24,
          },
          linked.open(`terminal/${resource.id}`),
          async () => {
            const reply = await linked.ask<TerminalsReply>("terminals", {
              op: "stop",
              id: resource.id,
            });
            if (reply.op === "refused") throw new Error(reply.reason);
            if (reply.op !== "stopped")
              throw new Error("The machine did not confirm that the terminal stopped");
          },
          focused,
          () => noteTerminalInput(linked, resource.id),
        );
        return {
          terminal: screen,
          close: () => screen.close(),
          focus: () => screen.focus(),
          active: (on) => screen.active(on),
        };
      }
      if (resource.kind === "file") {
        const file = fileView(
          (name) => linked.open(name),
          resource.path,
          () => contents.closePane(),
        );
        pane.center.replaceChildren(file.element);
        pane.describes(false);
        return { close: () => file.close() };
      }
      const draft = await showDraft(
        pane,
        linked,
        current,
        resource.id,
        focused,
        draftOffers.get(resource.id),
        sendInitial,
      );
      if (draft && resuming && resource.id === NEW) {
        resuming = false;
        draft.resume();
      }
      return {
        draft,
        close() {},
        focus() {
          if (draft && resuming && resource.id === NEW) {
            resuming = false;
            draft.resume();
          } else pane.center.querySelector<HTMLElement>(".draft-input")?.focus();
        },
      };
    },
  });
  addEventListener("focus", markShownRead);
  document.addEventListener("visibilitychange", markShownRead);
  document.addEventListener("close", markShownRead, true);
  addEventListener("resize", markShownRead);
  frame.element.addEventListener("contentvisibilitychange", markShownRead);

  const showTerminal = (terminal: Terminal, from: string, focus = true) => {
    terminals = [...terminals.filter((one) => one.id !== terminal.id), terminal];
    tree.update(sessions, shownId(), terminals, terminalId(location.hash));
    if (focus && location.hash === from)
      location.hash = `#/terminal/${encodeURIComponent(terminal.id)}`;
  };
  const openTerminal = async (
    cwd: string | null,
    command: string[],
    focus: () => boolean = () => true,
  ): Promise<void> => {
    const linked = link;
    if (!linked) throw new Error("The machine is not linked");
    const from = location.hash;
    const directory =
      cwd === ""
        ? await scratchDirectory(linked, true)
        : (cwd ?? (await chooseDirectory(linked, sessions[0]?.worktree ?? "")));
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
    if (link === linked) showTerminal(reply.terminal, from, focus());
  };
  const cloneNotices = element("div", { className: "clone-notices" });
  frame.element.append(cloneNotices);
  let picker: ReturnType<typeof showPicker> | undefined;
  let pickerOperation = 0;
  const scratchDraft = () => {
    contents.each((resource, view) => {
      if (resource.kind === "draft" && resource.id === NEW) view.draft?.scratch();
    });
    location.hash = newSessionHref();
  };
  const resumeDraft = () => {
    if (location.hash !== newSessionHref()) {
      // The draft takes it when it is drawn or shown again.
      resuming = true;
      location.hash = newSessionHref();
      return;
    }
    // On a narrow screen the tree would cover it, as routing would put it away.
    if (narrow.matches) frame.toggle("sidebar", false, false);
    contents.each((resource, view) => {
      if (resource.kind === "draft" && resource.id === NEW) view.draft?.resume();
    });
  };
  const pick = () => {
    const linked = link;
    if (!linked) return;
    const operation = ++pickerOperation;
    picker?.close();
    picker = showPicker({
      sessions: () => sessions,
      folders: async () => {
        const offered = await machinePlaces(linked);
        return {
          paths: [...offered.folders, ...offered.repositories],
          truncated: offered.truncated,
        };
      },
      browse() {
        void chooseDirectory(linked, sessions[0]?.cwd ?? "").then((path) => {
          if (path !== null && link === linked) location.hash = newSessionHref(path);
        });
      },
      async repositories(query) {
        if (link !== linked) return { handled: false, choices: [], truncated: false };
        const reply = await linked.ask<FileReply>("file", { op: "repository_choices", query });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "repository_choices")
          throw new Error("The machine did not answer with a repository");
        return reply;
      },
      async scratch(command, current) {
        if (link !== linked) throw new Error("The machine is no longer linked");
        const from = location.hash;
        const cwd = await scratchDirectory(linked, true);
        const active = () =>
          current() && link === linked && operation === pickerOperation && location.hash === from;
        if (!active()) return;
        await openTerminal(cwd, command, active);
      },
      async clone(target, command, current) {
        if (link !== linked) throw new Error("The machine is no longer linked");
        const from = location.hash;
        const reply = await linked.ask<FileReply>("file", {
          op: "clone",
          target,
          cols: 80,
          rows: 24,
        });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op === "cloned" && reply.path) {
          if (
            current() &&
            operation === pickerOperation &&
            link === linked &&
            location.hash === from
          ) {
            if (command === null) location.hash = newSessionHref(reply.path);
            else
              await openTerminal(
                reply.path,
                command,
                () => current() && operation === pickerOperation && link === linked,
              );
          }
          return;
        }
        if (reply.op !== "cloning") throw new Error("The machine did not start the clone");
        const permitted = current() && operation === pickerOperation;
        if (link === linked) showTerminal(reply.terminal, from, permitted);
        const href = `#/terminal/${encodeURIComponent(reply.terminal.id)}`;
        const text = element("span", {}, `Cloning ${target}…`);
        const dismiss = element(
          "button",
          { type: "button", className: "clone-dismiss", ariaLabel: "Dismiss clone status" },
          "Dismiss",
        );
        const notice = element(
          "aside",
          { className: "clone-notice", role: "status" },
          text,
          dismiss,
        );
        dismiss.addEventListener("click", () => notice.remove());
        cloneNotices.append(notice);
        void (async () => {
          while (link === linked) {
            const status = await linked.ask<FileReply>("file", {
              op: "cloned",
              target,
              after: reply.terminal.id,
            });
            if (status.op === "refused") throw new Error(status.reason);
            if (status.op !== "cloned")
              throw new Error("The machine did not answer with the clone status");
            if (status.running) {
              await new Promise((resolve) => setTimeout(resolve, 750));
              continue;
            }
            if (!status.path) {
              text.textContent =
                "The clone ended without a repository. Its output remains in the terminal.";
              return;
            }
            notice.remove();
            if (
              permitted &&
              operation === pickerOperation &&
              link === linked &&
              location.hash === href &&
              !document.querySelector("dialog[open]")
            ) {
              if (command === null) location.hash = newSessionHref(status.path);
              else
                await openTerminal(
                  status.path,
                  command,
                  () =>
                    permitted &&
                    operation === pickerOperation &&
                    link === linked &&
                    !document.querySelector("dialog[open]"),
                );
            }
            return;
          }
          text.textContent =
            "The machine disconnected. The clone can still be running in its terminal.";
        })().catch((error) => {
          text.textContent = `The clone could not be checked: ${error instanceof Error ? error.message : String(error)}`;
        });
      },
      choose(row) {
        if (link !== linked) return;
        if (row.kind === "scratch") {
          scratchDraft();
          return;
        }
        location.hash =
          row.kind === "session"
            ? `#/session/${encodeURIComponent(row.id)}`
            : newSessionHref(row.cwd);
      },
      terminal: async (cwd, command) => {
        if (link !== linked) throw new Error("The machine is no longer linked");
        await openTerminal(cwd, command);
      },
      closed() {
        picker = undefined;
      },
    });
  };
  const tree = sidebar(Date.now, machine, openTerminal, pick, scratchDraft);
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
    shownSession = undefined;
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
      if (terminal !== undefined || id) {
        contents.open({
          kind: terminal !== undefined ? "terminal" : "session",
          machine: device.server,
          id: terminal ?? id ?? "",
        });
      } else if (settings !== undefined) {
        contents.hide();
        if (settings === "profiles" && frame.center.querySelector(".profiles-view")) {
          refreshSettings(frame);
          return;
        }
        settingsScreen(frame, settings, {
          machine,
          ask: (request) =>
            link
              ? askSettings(link.open("settings"), request)
              : Promise.resolve({ op: "refused", reason: "The machine is not linked" }),
          profileAsk: (request) =>
            link
              ? askProfiles(link.open("profiles"), request)
              : Promise.resolve({ op: "refused", reason: "The machine is not linked" }),
          profileKey: device.server,
          openTerminal: (terminal) => {
            location.hash = `#/terminal/${encodeURIComponent(terminal.id)}`;
          },
        });
      } else {
        const fresh = location.hash.startsWith("#/new");
        if (!fresh && contents.layout.tabs.length > 0) contents.show();
        else {
          const id = offered ? `${NEW}?offer=${crypto.randomUUID()}` : location.hash || NEW;
          if (offered) {
            draftOffers.set(id, offered);
            offered = undefined;
          }
          contents.open({ kind: "draft", machine: device.server, id });
        }
      }
    } catch (error) {
      if (current()) failed(frame, error);
    }
  };
  addEventListener("hashchange", () => void route());
  bindKeys(frame, {
    picker: pick,
    layout(action) {
      // Closing is for the tab in sight; the rest bring the tabs back into it.
      if (action === "tab.close" && !frame.center.querySelector(".content-layout")) return;
      if (action.startsWith("tab.")) {
        if (contents.layout.tabs.length === 0) return;
        contents.show();
      } else if (!frame.center.querySelector(".content-layout")) return;
      if (action === "tab.next" || action === "tab.prev")
        contents.cycle(action === "tab.next" ? 1 : -1);
      else if (action === "tab.close") contents.closeTab();
      else if (action === "tab.last") contents.lastTab();
      else if (action === "tab.move_next" || action === "tab.move_prev")
        contents.moveTab(action === "tab.move_next" ? 1 : -1);
      else if (action === "window.wider" || action === "window.narrower")
        contents.resize("columns", action === "window.wider" ? RESIZE_STEP : -RESIZE_STEP);
      else if (action === "window.taller" || action === "window.shorter")
        contents.resize("rows", action === "window.taller" ? RESIZE_STEP : -RESIZE_STEP);
      else if (/^tab\.[1-9]$/.test(action)) contents.select(Number(action.slice(4)) - 1);
      else if (action === "pane.rows" || action === "pane.columns")
        contents.split(action === "pane.rows" ? "rows" : "columns");
      else if (action === "pane.close") contents.closePane();
      else if (action === "pane.equalize") contents.equalize();
      else if (action.startsWith("pane.")) contents.rearrange(action.slice("pane.".length));
    },
    move(action, area) {
      return ["content", "prompt", "terminal"].includes(area) && contents.navigate(action);
    },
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
    draft: scratchDraft,
    resume: resumeDraft,
    rename(id) {
      const target = id ?? shownId();
      if (target === undefined) return;
      if (target !== shownId()) {
        pendingRename = target;
        location.hash = `#/session/${encodeURIComponent(target)}`;
      } else if (shownSession !== undefined) shownSession.rename();
      else pendingRename = target;
    },
    terminal(command, row) {
      const session = row === undefined ? shownId() : row.session;
      const terminal = row === undefined ? terminalId(location.hash) : row.terminal;
      // A row that names no folder, no session and no terminal opens nothing.
      if (
        row !== undefined &&
        row.cwd === undefined &&
        row.session === undefined &&
        row.terminal === undefined
      )
        return;
      const cwd =
        row?.cwd !== undefined
          ? row.cwd
          : (sessions.find((one) => one.id === session)?.cwd ??
            terminals.find((one) => one.id === terminal)?.cwd ??
            null);
      openTerminal(cwd, command).catch((error: unknown) =>
        console.warn("the terminal could not be opened", error),
      );
    },
    stop(row) {
      const id = row === undefined ? shownId() : row.session;
      const linked = link;
      if (id === undefined || !linked) return;
      linked
        .ask<SessionsReply>("sessions", { op: "stop", id })
        .then((reply) => {
          if (reply.op === "refused") console.warn("the session was not stopped", reply.reason);
        })
        .catch((error: unknown) => console.warn("the session was not stopped", error));
    },
  });
  await keepLinked({
    connect: () => connect(linkUrl, device.secret, device.server),
    linked: (made) => {
      link = made;
      relayNotices?.close();
      relayNotices = relayReview((request) => relayReply(made.open("relays"), request));
      frame.element.insertBefore(relayNotices.element, frame.element.children[1] ?? null);
      banner.remove();
      watch?.close();
      const peerStarts = new PeerStarts();
      watch = watchSessions(
        made.open("sessions"),
        (listed) => {
          const reveal = peerStarts.observe(
            listed,
            listed.find((session) => session.id === shownId())?.code,
            document.visibilityState === "visible" &&
              document.hasFocus() &&
              frame.contentVisible() &&
              !document.querySelector("dialog[open]"),
          );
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
          picker?.update();
          sendInitial(sessions);
          const id = shownId();
          tree.update(sessions, id, terminals, terminalId(location.hash));
          frame.standing(standing(sessions));
          contents.each((resource, view, paneId) => {
            if (resource.kind !== "session") return;
            const session = sessions.find((one) => one.id === resource.id);
            if (session) view.session?.update(session);
            if (view.waiting && session?.state !== "starting") contents.retry(paneId);
          });
          contents.refresh();
          markShownRead();
          for (const id of reveal) contents.open({ kind: "session", machine: device.server, id });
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
          contents.each((resource, view) => {
            if (resource.kind !== "terminal") return;
            const current = terminals.find((one) => one.id === resource.id);
            if (current) view.terminal?.update(current);
          });
          contents.refresh();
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
        if (reason !== null && watch === watched) {
          if (settingsPlace(location.hash) === "profiles") tree.error(reason);
          else failed(frame, reason);
        }
      });
      void route();
    },
    lost: (reason) => {
      relayNotices?.close();
      relayNotices = undefined;
      picker?.close();
      link = undefined;
      contents.disconnect();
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

async function showDraft(
  frame: Shell,
  link: Link,
  current: () => boolean,
  hash = location.hash,
  focused: () => boolean = () => true,
  offer: StartOffer | undefined,
  sendInitial: (listed: Session[]) => void,
): Promise<import("./draft.ts").DraftScreen | undefined> {
  const agents = await link.ask<SessionsReply>("sessions", { op: "agents" });
  if (!current()) return;
  return draftScreen(frame, {
    focus: focused(),
    machine,
    agents: startAgents(agents.op === "agents" ? agents.agents : []),
    cwd: offer?.cwd ?? draftPlace(hash) ?? "",
    worktree: offer?.worktree ?? "",
    from: offer?.from,
    prompt: offer?.prompt,
    kept: async (agent, cwd) => {
      const folder = cwd || (await scratchDirectory(link, false));
      return keptChoices(
        await link.ask<SessionsReply>("sessions", { op: "kept", agent, cwd: folder }),
      ).map((one) => ({ ...one, cwd: folder }));
    },
    options: async (agent, cwd, resume, worktree, from, profileRevision) => {
      const folder = cwd || (await scratchDirectory(link, false));
      const reply = await link.ask<SessionsReply>("sessions", {
        op: "options",
        ...(profileRevision === undefined ? {} : { profile_revision: profileRevision }),
        agent,
        cwd: folder,
        ...(resume ? { resume } : {}),
        ...(worktree ? { worktree } : {}),
        ...(from === undefined ? {} : { from }),
      });
      if (reply.op === "refused") throw new Error(reply.reason);
      if (reply.op !== "options") throw new Error("The machine did not report agent options");
      return { cwd: reply.cwd, options: reply.options };
    },
    choose: (from) => chooseDirectory(link, from),
    start: async ({
      cwd,
      agent,
      worktree,
      resume,
      prompt,
      configOptions,
      optionsCwd,
      from,
      profileRevision,
    }) => {
      if (!cwd && worktree) return "Choose a project before creating a worktree";
      if (!cwd) cwd = await scratchDirectory(link, true);
      const started = await link.ask<SessionsReply>("sessions", {
        op: "start",
        ...(profileRevision === undefined ? {} : { profile_revision: profileRevision }),
        cwd,
        agent,
        ...(resume === undefined ? {} : { resume }),
        ...(configOptions?.length
          ? { config_options: configOptions, options_cwd: optionsCwd }
          : {}),
        ...(worktree === "" ? {} : { worktree }),
        ...(from === undefined ? {} : { from }),
      });
      if (started.op === "refused") return started.reason;
      if (started.op !== "started") return "The machine answered something else";
      firstPrompts.add(started.session.id, prompt);
      sendInitial([
        ...sessions.filter((one) => one.id !== started.session.id),
        sessions.find((one) => one.id === started.session.id) ?? started.session,
      ]);
      if (current() && focused())
        location.hash = `#/session/${encodeURIComponent(started.session.id)}`;
      return undefined;
    },
  });
}

// What was copied or cut is a machine's paths: kept for each link, so it pastes
// only among the trees of the machine it came from.
const heldByLink = new WeakMap<Link, ClipHolder>();
function heldFiles(link: Link): ClipHolder {
  let held = heldByLink.get(link);
  if (held === undefined) {
    held = {};
    heldByLink.set(link, held);
  }
  return held;
}

function chooseDirectory(link: Link, from: string): Promise<string | null> {
  const offered = machinePlaces(link);
  return chooseFolder(
    {
      list: (path, hidden) =>
        link.ask<FileReply>(
          "file",
          path === null ? { op: "list", hidden } : { op: "list", path, hidden },
        ),
      sessions,
      repositories: async () => {
        return (await offered).repositories;
      },
      folders: async () => {
        const places = await offered;
        return { paths: [...places.roots, ...places.folders], truncated: places.truncated };
      },
    },
    from,
  );
}

async function scratchDirectory(link: Link, create: boolean): Promise<string> {
  const reply = await link.ask<FileReply>("file", { op: "scratch", create });
  if (reply.op === "refused") throw new Error(reply.reason);
  if (reply.op !== "scratch") throw new Error("The machine did not locate scratch");
  return reply.path;
}

async function machinePlaces(link: Link): Promise<FilePlaces> {
  const reply = await link.ask<FileReply>("file", { op: "places" });
  if (reply.op === "refused") throw new Error(reply.reason);
  if (reply.op !== "places") throw new Error("The machine did not list its work folders");
  return reply;
}

async function showSession(
  frame: Shell,
  link: Link,
  id: string,
  current: () => boolean,
  shown: () => void,
  focused: () => boolean,
  showFile: (path: string) => void,
  retarget: (session: Session) => void,
  reviewRelay: (id: string) => void,
): Promise<ContentView | undefined> {
  let session = sessions.find((one) => one.id === id);
  if (session === undefined) {
    const listed = await link.ask<SessionsReply>("sessions", { op: "list" });
    if (!current()) return;
    session = listed.op === "sessions" ? listed.sessions.find((one) => one.id === id) : undefined;
  }
  session = sessions.find((one) => one.id === id) ?? session;
  if (session === undefined) {
    failed(frame, `No session ${id} on this machine`);
    return;
  }
  if (session.state === "starting") {
    frame.center.replaceChildren(
      element(
        "div",
        { className: "center-content note-page", role: "status" },
        "Starting the agent…",
      ),
    );
    return { waiting: true, close() {} };
  }
  let connection = await sessionChat(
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
  const watched = new ConversationWatch();
  const renameSession = async (title: string) => {
    const reply = await link.ask<SessionsReply>("sessions", { op: "rename", id, title });
    if (reply.op === "refused") throw new Error(reply.reason);
  };
  chat.connection = {
    ...watched.tee(connection),
    prompt: namePrompts(connection.prompt, renameSession, (error) => {
      if (current()) show("Could not save the session name", element("p", {}, String(error)));
    }),
  };
  const theme = chatTheme();
  if (theme !== undefined) chat.theme = theme;
  const draft = bindPromptDraft(chat, promptDrafts, machine, id);
  const cwd = session.cwd;
  let screen: SessionScreen | undefined;
  let wasNative = false;
  const native = nativeSession(
    link,
    session,
    connection.nativeTui,
    focused,
    () => {
      const active = native.active();
      const returned = wasNative && !active;
      wasNative = active;
      if (session) screen?.update(session);
      if (returned && screen?.conversationVisible() && focused())
        void chat.updateComplete.then(() => {
          if (current() && !native.active() && screen?.conversationVisible() && focused())
            chat.focusInput();
        });
    },
    async (next) => {
      const replacement = await sessionChat(
        link.open(`session/${next.id}`),
        linkBlobs(() => link.open("blob"), next.id),
      );
      if (!current()) {
        replacement.close();
        return;
      }
      connection.close();
      connection = replacement;
      id = next.id;
      session = next;
      chat.connection = {
        ...watched.tee(connection),
        prompt: namePrompts(connection.prompt, renameSession, (error) => {
          if (current()) show("Could not save the session name", element("p", {}, String(error)));
        }),
      };
      draft.retarget(next.id, true);
      sessions = [next, ...sessions.filter((one) => one.id !== next.id)];
      native.update(next, connection.nativeTui);
      screen?.update(next);
      retarget(next);
      await chat.updateComplete;
      if (current() && focused()) chat.focusInput();
    },
  );
  screen = sessionScreen(frame, machine, {
    session,
    correspondence: (after) => readCorrespondence(link.open("correspondence"), id, after),
    importedHistory: (after) => readImportedHistory(link.open("correspondence"), id, after),
    timeline: () => readTimeline(link.open("timeline"), id),
    requests: (action) => requestPolicy(link.open("requests"), { ...action, session: id }),
    relays: async (after) => {
      const reply = await relayReply(link.open("relays"), { op: "list", session: id, after });
      if (reply.op !== "proposals")
        throw new Error("The machine did not return the relay history.");
      return reply;
    },
    reviewRelay,
    chat,
    conversation: (seen) => watched.subscribe(seen),
    processes: {
      list: async () => {
        const reply = await link.ask<SessionsReply>("sessions", { op: "processes", id });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "processes") throw new Error("The machine did not list the processes.");
        return reply.processes;
      },
      stop: async (one) => {
        const reply = await link.ask<SessionsReply>("sessions", {
          op: "stop_process",
          id,
          pid: one.pid,
          started: one.started,
        });
        if (reply.op === "refused") throw new Error(reply.reason);
      },
    },
    native,
    work: () => watchWork(link.open("work")),
    find: () => link.ask<FileReply>("file", { op: "find", path: cwd }),
    createEntry: (folder, name, directory) =>
      link.ask<FileReply>("file", { op: "create", folder, name, directory }),
    operateEntries: {
      transfer: (paths, folder, moving) =>
        link.ask<FileReply>("file", { op: "transfer", paths, folder, moving }),
      trash: (paths) => link.ask<FileReply>("file", { op: "trash", paths }),
      held: heldFiles(link),
    },
    showFile,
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
      if (reply.op === "started" && current() && focused())
        location.hash = `#/session/${encodeURIComponent(reply.session.id)}`;
    },
  });
  if (narrow.matches) frame.toggle("details", false, false);
  const view: ContentView = {
    session: {
      ...screen,
      update(next) {
        session = next;
        native.update(next, connection.nativeTui);
        screen?.update(next);
      },
    },
    close() {
      native.close();
      draft.close();
      connection.close();
      screen?.close();
    },
    focus() {
      if (native.active()) native.focus();
      else if (!connection.readOnly) chat.focusInput();
    },
    active(on) {
      native.resize(on);
      screen?.active?.(on);
    },
    displayed: async (through) => {
      await connection.displayed(through);
      await chat.updateComplete;
    },
  };
  await chat.updateComplete;
  if (!current()) {
    view.close();
    return;
  }
  if (pendingRename === id && focused()) {
    pendingRename = undefined;
    screen.rename();
  } else if (!connection.readOnly && focused()) chat.focusInput();
  return view;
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
