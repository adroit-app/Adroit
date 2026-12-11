// A session as the page shows it: its tab, and a file opened beside it, in
// the content; an overview of it, its files, its changes and what extensions add about its
// worktree in the details, over how full its context is and its account's limits.

import type { ShowView } from "./added-view.ts";
import { changesView } from "./changes-view.ts";
import type { ImportedPage, Page } from "./correspondence.ts";
import { correspondenceView } from "./correspondence-view.ts";
import { details } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import type { CreateEntry } from "./file-creation.ts";
import type { EntryOperations } from "./file-operations.ts";
import { fileTree } from "./file-tree.ts";
import type { FileView } from "./file-view.ts";
import type { FileReply } from "./folders.ts";
import { icon } from "./icons.ts";
import { type OverviewView, overviewView } from "./overview.ts";
import { arranged, keptPanel } from "./panel.ts";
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
  let overviewWasVisible = false;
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
  let overview: OverviewView | undefined;
  let stopDigest: (() => void) | undefined;
  const readRelays = parts.relays;
  let relays: ReturnType<typeof relaysView> | undefined;
  let relaysWasVisible = false;
  const changeRequests = parts.requests;
  let requests: ReturnType<typeof requestsView> | undefined;
  let requestsWasVisible = false;
  const readTimeline = parts.timeline;
  let timeline: ReturnType<typeof timelineView> | undefined;
  let timelineWasVisible = false;
  const readCorrespondence = parts.correspondence;
  let correspondence: ReturnType<typeof correspondenceView> | undefined;
  let correspondenceWasVisible = false;
  let active = true;
  const arrangement = keptPanel();
  const usage = sessionUsage(session.agent, parts.work, parts.conversation);
  frame.details.replaceChildren(
    details(
      arranged(
        [
          {
            name: "overview",
            label: "Overview",
            icon: "layout-dashboard",
            make: () => {
              overview = overviewView(session, undefined, parts.processes, arrangement.overview);
              stopDigest = parts.conversation?.((digest) => overview?.conversation(digest));
              return overview;
            },
          },
          {
            name: "files",
            label: "Files",
            icon: "files",
            make: () =>
              fileTree(
                treeWatch(),
                cwd,
                openFile,
                parts.find,
                parts.createEntry,
                parts.operateEntries,
              ),
          },
          {
            name: "changes",
            label: "Changes",
            icon: "git-commit",
            make: () => changesView(watch(), cwd),
          },
          ...(changeRequests
            ? [
                {
                  name: "requests",
                  label: "Requests",
                  icon: "message" as const,
                  make: () => {
                    requests = requestsView(changeRequests);
                    return requests;
                  },
                },
              ]
            : []),
          ...(readRelays
            ? [
                {
                  name: "relays",
                  label: "Relays",
                  icon: "message" as const,
                  make: () => {
                    relays = relaysView(readRelays, parts.reviewRelay);
                    return relays;
                  },
                },
              ]
            : []),
          ...(readTimeline
            ? [
                {
                  name: "timeline",
                  label: "Timeline",
                  icon: "list-check" as const,
                  make: () => {
                    timeline = timelineView(readTimeline);
                    return timeline;
                  },
                },
              ]
            : []),
          ...(readCorrespondence
            ? [
                {
                  name: "correspondence",
                  label: "Correspondence",
                  icon: "message" as const,
                  make: () => {
                    correspondence = correspondenceView(readCorrespondence, parts.importedHistory);
                    return correspondence;
                  },
                },
              ]
            : []),
          {
            name: "added",
            label: "Extensions",
            icon: "puzzle",
            make: () => worktreeAdded(watch, session.worktree, parts.run, parts.show),
          },
        ],
        arrangement.tabs,
      ),
    ).element,
    usage.element,
  );
  frame.describes(true);
  return {
    rename,
    active(on) {
      if (on === active) return;
      active = on;
      if (!on) {
        overviewWasVisible = overview !== undefined && !overview.element.hidden;
        overview?.hide();
        relaysWasVisible = relays !== undefined && !relays.element.hidden;
        relays?.hide();
        requestsWasVisible = requests !== undefined && !requests.element.hidden;
        requests?.hide();
        correspondenceWasVisible = correspondence !== undefined && !correspondence.element.hidden;
        correspondence?.hide();
        timelineWasVisible = timeline !== undefined && !timeline.element.hidden;
        timeline?.hide();
      } else {
        if (overviewWasVisible) overview?.show();
        if (relaysWasVisible) relays?.show();
        if (requestsWasVisible) requests?.show();
        if (correspondenceWasVisible) correspondence?.show();
        if (timelineWasVisible) timeline?.show();
      }
    },
    conversationVisible: () =>
      !parts.chat.hidden && parts.chat.isConnected && frame.contentVisible(),
    update(next) {
      session = next;
      draw();
      overview?.update(next);
    },
    close() {
      relays?.close();
      stopDigest?.();
      overview?.hide();
      requests?.close();
      correspondence?.close();
      timeline?.close();
      usage.close();
      work?.close();
      treeWork?.close();
      view?.file.close();
    },
  };
}
