// A session as the page shows it: its tab, and a file opened beside it, in
// the content; an overview of it, its files, its changes and what extensions add about its
// worktree in the details, over how full its context is and its account's limits.

import type { ShowView } from "./added-view.ts";
import { changesView } from "./changes-view.ts";
import type { ImportedPage, Page } from "./correspondence.ts";
import { correspondenceView } from "./correspondence-view.ts";
import { type DetailView, details } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import type { CreateEntry } from "./file-creation.ts";
import type { EntryOperations } from "./file-operations.ts";
import { fileTree } from "./file-tree.ts";
import type { FileView } from "./file-view.ts";
import type { FileReply } from "./folders.ts";
import { icon } from "./icons.ts";
import { isOverviewPart, type OverviewView, overviewView } from "./overview.ts";
import { keptPanel, type PanelComponent, shownLayout } from "./panel.ts";
import type { ProcessSource } from "./processes.ts";
import type { RelayPage } from "./relays.ts";
import { relaysView } from "./relays-view.ts";
import type { Policy, PolicyAction } from "./requests.ts";
import { requestsView } from "./requests-view.ts";
import { sessionUsage } from "./session-usage.ts";
import type { Session } from "./sessions.ts";
import { glyph, type Shell } from "./shell.ts";
import type { Tree as TimelineTree } from "./timeline.ts";
import { timelineView } from "./timeline-view.ts";
import { baseName, sessionCrumbs, sessionName, sessionState } from "./tree-rows.ts";
import type { CommandReply, Subject, WorkWatch } from "./work.ts";
import { worktreeAdded } from "./worktree-added.ts";

/** What a session's screen is made of, given by the page or by a story. */
export interface SessionParts {
  session: Session;
  correspondence?(after?: number): Promise<Page>;
  importedHistory?(after?: number): Promise<ImportedPage>;
  timeline?(): Promise<TimelineTree[]>;
  requests?(action: PolicyAction): Promise<Policy>;
  relays?(after?: number): Promise<RelayPage>;
  reviewRelay?(id: string): void;
  /** The session's conversation: an `<adroit-chat>`. */
  chat: HTMLElement;
  /** Tells what the conversation holds, as the Chat reads it; returns a function that stops it. */
  conversation?(seen: (digest: Digest) => void): () => void;
  /** The processes the session's agent started, read and stopped while the overview is shown. */
  processes?: ProcessSource;
  native?: { element: HTMLElement; controls: HTMLElement; active(): boolean };
  /** The work stream, opened the first time the files or the changes are shown. */
  work(): WorkWatch;
  /** Lists the files of the session's repository, to find one by name. */
  find(): Promise<FileReply>;
  createEntry?: CreateEntry;
  /** Copies, moves and trashes what the files tree chose. */
  operateEntries?: EntryOperations;
  /** Opens `path` in a view; `closed` is told when its close button is pressed. */
  openFile(path: string, closed: () => void): FileView;
  /** Opens a file in the window's global content layout when provided. */
  showFile?(path: string): void;
  /** Has an extension run its command about `subject`. */
  run(subject: Subject, extension: string, id: string, argument?: unknown): Promise<CommandReply>;
  /** Shows what a command answered. */
  show: ShowView;
  /** Stops the agent while retaining its conversation. */
  stop?(): Promise<void>;
  /** Continues the agent's record in a running session. */
  resume?(): Promise<void>;
  rename?(title: string): Promise<void>;
  /** The conversation tab became visible. */
  shown?(): void;
}

export interface SessionScreen {
  /** Draws how the session stands now. */
  update(session: Session): void;
  rename(): void;
  conversationVisible(): boolean;
  active?(on: boolean): void;
  /** Gives up the streams the screen opened. */
  close(): void;
}

export function sessionScreen(frame: Shell, machine: string, parts: SessionParts): SessionScreen {
  let session = parts.session;
  const cwd = session.cwd;
  let work: WorkWatch | undefined;
  const watch = () => {
    work ??= parts.work();
    return work;
  };
  // The tree looks into the repository for its marks while the changes look
  // at a diff or the history: a sight holds one look, so it has its own.
  let treeWork: WorkWatch | undefined;
  const treeWatch = () => {
    treeWork ??= parts.work();
    return treeWork;
  };

  const sessionTab = element("button", { type: "button", className: "tab session-tab" });
  const action = element("button", { type: "button", className: "tab", title: "Session actions" });
  const problem = element("p", { className: "problem session-problem", role: "status" });
  let acting = false;
  action.addEventListener("click", () => {
    const run = session.running || session.state === "sleeping" ? parts.stop : parts.resume;
    if (run === undefined || acting || session.state === "starting") return;
    acting = true;
    action.disabled = true;
    problem.textContent = "";
    void run()
      .catch((error: unknown) => {
        problem.textContent = String(error);
      })
      .finally(() => {
        acting = false;
        draw();
      });
  });
  const editor = element("input", {
    type: "text",
    className: "tab",
    ariaLabel: "Session name",
    hidden: true,
  });
  let editing = false;
  const cancelName = () => {
    editing = false;
    editor.hidden = true;
    sessionTab.hidden = false;
  };
  const rename = () => {
    if (parts.rename === undefined) return;
    editing = true;
    editor.value = session.title ?? "";
    editor.hidden = false;
    sessionTab.hidden = true;
    editor.focus();
    editor.select();
  };
  sessionTab.addEventListener("dblclick", rename);
  editor.addEventListener("blur", cancelName);
  editor.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelName();
      sessionTab.focus();
    }
    if (event.key !== "Enter" || !editing) return;
    event.preventDefault();
    const asked = editor.value;
    cancelName();
    if (asked === session.title) return;
    void parts.rename?.(asked).catch((error: unknown) => {
      problem.textContent = String(error);
    });
    sessionTab.focus();
  });
  const tabsRow = element("div", { className: "tabs-row" }, sessionTab, editor, action);
  if (parts.native) tabsRow.append(parts.native.controls);
  const content = element("div", { className: "center-content" }, parts.chat);
  if (parts.native) content.append(parts.native.element);
  // A file opened from the details is shown in a tab of its own beside the
  // session's, until it is closed; opening another closes the one shown.
  let view: { tab: HTMLElement; file: FileView } | undefined;
  let fileShown = false;
  const choose = (onFile: boolean) => {
    fileShown = onFile;
    parts.chat.hidden = onFile || (parts.native?.active() ?? false);
    if (parts.native) parts.native.element.hidden = onFile || !parts.native.active();
    if (!onFile) parts.shown?.();
    sessionTab.classList.toggle("active", !onFile);
    if (view !== undefined) {
      view.file.element.hidden = !onFile;
      view.tab.classList.toggle("active", onFile);
    }
  };
  const closeFile = () => {
    if (view === undefined) return;
    view.file.close();
    view.file.element.remove();
    view.tab.remove();
    view = undefined;
    choose(false);
  };
  const openFile = (path: string) => {
    if (parts.showFile) {
      parts.showFile(path);
      return;
    }
    closeFile();
    const file = parts.openFile(path, closeFile);
    const shut = element(
      "span",
      { className: "tab-close", title: "Close the file", role: "button" },
      icon("x", 12),
    );
    shut.addEventListener("click", (event) => {
      event.stopPropagation();
      closeFile();
    });
    const tab = element(
      "button",
      { type: "button", className: "tab file-tab", title: path },
      icon("file", 14),
      baseName(path),
      shut,
    );
    tab.addEventListener("click", () => choose(true));
    tabsRow.append(tab);
    content.append(file.element);
    view = { tab, file };
    choose(true);
  };
  sessionTab.addEventListener("click", () => choose(false));

  const stoppedPrompt = element(
    "p",
    { slot: "composer", className: "note" },
    "This session is stopped. Continue it to send another prompt.",
  );
  const draw = () => {
    parts.chat.hidden = fileShown || (parts.native?.active() ?? false);
    if (parts.native) parts.native.element.hidden = fileShown || !parts.native.active();
    if (!session.running && session.state !== "sleeping") parts.chat.append(stoppedPrompt);
    else stoppedPrompt.remove();
    sessionTab.replaceChildren(
      glyph(sessionState(session)),
      ...(session.code ? [element("span", { className: "session-code" }, session.code)] : []),
      sessionName(session),
    );
    sessionTab.title = session.cwd;
    action.textContent =
      session.state === "starting"
        ? "Starting…"
        : session.running || session.state === "sleeping"
          ? "Stop"
          : "Continue";
    action.hidden =
      session.running || session.state === "sleeping"
        ? parts.stop === undefined
        : parts.resume === undefined;
    action.disabled = acting || session.state === "starting";
    if (parts.native?.active()) action.hidden = true;
    frame.crumbs(sessionCrumbs(machine, session));
  };
  draw();
  choose(false);
  frame.center.replaceChildren(
    element("div", { className: "tabs" }, element("div", { className: "tabs-scroll" }, tabsRow)),
    problem,
    content,
  );
  // The views that read while they are shown, and stop when the screen is
  // put aside: those shown then are shown again when it comes back.
  const pausing: { view: DetailView; wasShown: boolean }[] = [];
  const closing: { close(): void }[] = [];
  const overviews: OverviewView[] = [];
  let digest: Digest | undefined;
  let stopDigest: (() => void) | undefined;
  let active = true;
  const paused = <T extends DetailView>(view: T): T => {
    pausing.push({ view, wasShown: false });
    return view;
  };
  const closed = <T extends { close(): void }>(view: T): T => {
    closing.push(view);
    return view;
  };
  const make = (component: PanelComponent): DetailView => {
    if (isOverviewPart(component)) {
      const made = overviewView(session, digest, parts.processes, [component]);
      overviews.push(made);
      stopDigest ??= parts.conversation?.((read) => {
        digest = read;
        for (const one of overviews) one.conversation(read);
      });
      return paused(made);
    }
    switch (component) {
      case "files":
        return fileTree(
          treeWatch(),
          cwd,
          openFile,
          parts.find,
          parts.createEntry,
          parts.operateEntries,
        );
      case "changes":
        return changesView(watch(), cwd);
      case "requests":
        return parts.requests ? paused(closed(requestsView(parts.requests))) : missing(component);
      case "relays":
        return parts.relays
          ? paused(closed(relaysView(parts.relays, parts.reviewRelay)))
          : missing(component);
      case "timeline":
        return parts.timeline ? paused(closed(timelineView(parts.timeline))) : missing(component);
      case "correspondence":
        return parts.correspondence
          ? paused(closed(correspondenceView(parts.correspondence, parts.importedHistory)))
          : missing(component);
      case "added":
        return worktreeAdded(watch, session.worktree, parts.run, parts.show);
    }
  };
  const has = (component: PanelComponent) =>
    (component !== "processes" || parts.processes !== undefined) &&
    (component !== "requests" || parts.requests !== undefined) &&
    (component !== "relays" || parts.relays !== undefined) &&
    (component !== "timeline" || parts.timeline !== undefined) &&
    (component !== "correspondence" || parts.correspondence !== undefined);
  const usage = sessionUsage(session.agent, parts.work, parts.conversation);
  frame.details.replaceChildren(
    details(shownLayout(keptPanel(), has), make).element,
    usage.element,
  );
  frame.describes(true);
  return {
    rename,
    active(on) {
      if (on === active) return;
      active = on;
      for (const one of pausing) {
        if (!on) {
          one.wasShown = !one.view.element.hidden;
          one.view.hide();
        } else if (one.wasShown) one.view.show();
      }
    },
    conversationVisible: () =>
      !parts.chat.hidden && parts.chat.isConnected && frame.contentVisible(),
    update(next) {
      session = next;
      draw();
      for (const one of overviews) one.update(next);
    },
    close() {
      stopDigest?.();
      for (const one of overviews) one.hide();
      for (const one of closing) one.close();
      usage.close();
      work?.close();
      treeWork?.close();
      view?.file.close();
    },
  };
}

/** What stands for a component the session does not have, if a layout places it anyway. */
function missing(component: PanelComponent): DetailView {
  const note = element("p", { className: "note" }, `This session has no ${component}.`);
  return {
    element: note,
    show: () => {
      note.hidden = false;
    },
    hide: () => {
      note.hidden = true;
    },
  };
}
