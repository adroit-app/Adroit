// A session as the page shows it: its tab, and a file opened beside it, in
// the content; an overview of it, its files, its changes and what extensions add about its
// worktree in the details, over how full its context is and its account's limits.

import { type SessionConfigOption, settingPicks } from "@adroit-app/chat-core";
import type { ImageActions } from "@adroit-app/chat-ui";
import type { ShowView } from "./added-view.ts";
import { changesView } from "./changes-view.ts";
import type { ImportedPage, Page } from "./correspondence.ts";
import { correspondenceView } from "./correspondence-view.ts";
import { type Details, type DetailView, details } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import type { CreateEntry } from "./file-creation.ts";
import type { EntryOperations } from "./file-operations.ts";
import { fileTree } from "./file-tree.ts";
import type { FileView } from "./file-view.ts";
import type { FileReply } from "./folders.ts";
import { showImage } from "./image-preview.ts";
import { keysIn } from "./keys.ts";
import { machineStatus } from "./machine-status.ts";
import { isOverviewPart, type OverviewView, overviewView } from "./overview.ts";
import {
  followKeptPanel,
  keptPanel,
  type PanelComponent,
  type PanelLayout,
  panelText,
  shownLayout,
  tabAfter,
} from "./panel.ts";
import type { ProcessSource } from "./processes.ts";
import type { RelayPage } from "./relays.ts";
import { relaysView } from "./relays-view.ts";
import type { Policy, PolicyAction } from "./requests.ts";
import { requestsView } from "./requests-view.ts";
import { resumePicks, resumeValues, type StartValue } from "./resume-picks.ts";
import { sessionUsage } from "./session-usage.ts";
import { agentLabel, hasEnded, type Session } from "./sessions.ts";
import { glyph, type Shell, type Winbar, type WinbarHandle } from "./shell.ts";
import { SignInRequired } from "./sign-in.ts";
import type { Tree as TimelineTree } from "./timeline.ts";
import { timelineView } from "./timeline-view.ts";
import { sessionCrumbs, sessionState, windowName } from "./tree-rows.ts";
import { winbarStrip } from "./winbar.ts";
import type { MenuEntry } from "./window-menu.ts";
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
  /**
   * The session's conversation: an `<adroit-chat>`, which names it by
   * `sessionTitle` and holds the settings it last ran with.
   */
  chat: HTMLElement & {
    sessionTitle?: string;
    imageActions?: ImageActions | null;
    controller?: {
      state: { configOptions: readonly SessionConfigOption[] };
      subscribe(listener: () => void): () => void;
    } | null;
  };
  /** Tells what the conversation holds, as the Chat reads it; returns a function that stops it. */
  conversation?(seen: (digest: Digest) => void): () => void;
  /** The processes the session's agent started, read and stopped while the overview is shown. */
  processes?: ProcessSource;
  native?: {
    element: HTMLElement;
    active(): boolean;
    offered(): { label: string; run(): void; disabled: boolean } | undefined;
    back(): void;
    backable(): boolean;
    /** Where it says what went wrong last. */
    problem?: HTMLElement;
  };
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
  /** Forgets the stopped session, after asking. */
  forget?(): void;
  /** Continues the agent's record in a running session. */
  /** Continues the stopped session, its new agent starting with `values`. */
  resume?(values: StartValue[]): Promise<void>;
  /** Opens the sign-in continuing the session waits for. */
  signIn?(): Promise<unknown>;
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

  const problem = element("p", { className: "problem session-problem", role: "status" });
  const failed = (error: unknown) => {
    problem.textContent = error instanceof Error ? error.message : String(error);
    if (!(error instanceof SignInRequired) || !parts.signIn) return;
    const signIn = element("button", { type: "button", className: "button" }, "Sign in");
    signIn.addEventListener("click", () => void parts.signIn?.().catch(failed));
    problem.append(" ", signIn);
  };
  let acting = false;
  /** Stops or continues the session, one at a time. */
  const act = (run: (() => Promise<void>) | undefined) => {
    if (run === undefined || acting || session.state === "starting") return;
    acting = true;
    problem.textContent = "";
    draw();
    void run()
      .catch(failed)
      .finally(() => {
        acting = false;
        draw();
      });
  };
  const stoppable = () => !hasEnded(session);

  // The window's bar, or, where the session is not shown in a window of its
  // own, a bar like it at the top of what it is shown in.
  const ownBar = frame.winbar
    ? undefined
    : winbarStrip({ label: windowName(session, parts.chat.sessionTitle), window: () => [] });
  const back = element("button", { type: "button", className: "winbar-back" }, "Back to chat");
  back.addEventListener("click", () => parts.native?.back());
  const badge = element("span", { className: "native-badge" });
  const menu = (): MenuEntry[] => {
    const native = parts.native?.offered();
    return [
      ...(parts.rename
        ? [{ label: "Rename", keys: keysIn("session.rename", "content"), run: () => bar.rename() }]
        : []),
      {
        label: "Copy name",
        run: () => void navigator.clipboard.writeText(windowName(session, parts.chat.sessionTitle)),
      },
      ...(native && !native.disabled ? [{ label: native.label, run: native.run }] : []),
      ...(stoppable() && parts.stop && session.state !== "starting"
        ? [
            {
              label: "Stop session",
              keys: keysIn("session.stop", "content"),
              run: () => act(parts.stop),
              last: true,
            },
          ]
        : []),
      ...(!stoppable() && parts.forget
        ? [
            {
              label: "Forget session…",
              keys: keysIn("session.stop", "content"),
              run: () => parts.forget?.(),
              last: true,
            },
          ]
        : []),
    ];
  };
  let bar: WinbarHandle = { rename() {} };
  const drawBar = () => {
    const inTerminal = parts.native?.active() ?? false;
    badge.textContent = `In ${agentLabel(session.agent)}'s terminal`;
    back.disabled = !(parts.native?.backable() ?? false);
    const said: Winbar = {
      mark: glyph(sessionState(session)),
      name: windowName(session, parts.chat.sessionTitle),
      ...(parts.rename
        ? {
            rename: (title: string) => {
              problem.textContent = "";
              void parts.rename?.(title).catch(failed);
            },
          }
        : {}),
      extra: inTerminal ? [badge, back] : [],
      menu,
    };
    bar = frame.winbar?.(said) ?? ownBar?.set(said) ?? bar;
  };

  const content = element("div", { className: "center-content" }, parts.chat);
  if (parts.native) content.append(parts.native.element);
  // A file opened from the details is shown in a window beside the session's;
  // where there are no windows, in the session's place until it is closed.
  let view: FileView | undefined;
  let fileShown = false;
  const choose = (onFile: boolean) => {
    fileShown = onFile;
    parts.chat.hidden = onFile || (parts.native?.active() ?? false);
    if (parts.native) parts.native.element.hidden = onFile || !parts.native.active();
    if (!onFile) parts.shown?.();
    if (view !== undefined) view.element.hidden = !onFile;
  };
  const closeFile = () => {
    if (view === undefined) return;
    view.close();
    view.element.remove();
    view = undefined;
    choose(false);
  };
  const openFile = (path: string) => {
    if (parts.showFile) {
      parts.showFile(path);
      return;
    }
    closeFile();
    view = parts.openFile(path, closeFile);
    content.append(view.element);
    choose(true);
  };

  const continueButton = element(
    "button",
    { type: "button", className: "button primary" },
    "Continue",
  );
  const forgetButton = element("button", { type: "button", className: "button" }, "Forget…");
  forgetButton.addEventListener("click", () => parts.forget?.());
  const chosen = new Map<string, string>();
  const lastPicks = () => settingPicks(parts.chat.controller?.state.configOptions ?? []);
  continueButton.addEventListener("click", () => {
    const values = resumeValues(lastPicks(), chosen);
    act(parts.resume && (() => parts.resume?.(values) ?? Promise.resolve()));
  });
  // Redrawn only when what can be picked changes, so an open menu's button stays.
  let picked = "";
  const drawPicks = () => {
    const picks = lastPicks();
    const now = JSON.stringify(picks);
    if (now === picked) return;
    picked = now;
    stoppedPicks.replaceChildren(resumePicks(picks, chosen));
    stoppedHint.textContent = picks.length
      ? "Continue starts a new agent on the same conversation, with these settings."
      : "Continue starts a new agent on the same conversation.";
  };
  let unfollow: (() => void) | undefined;
  const follow = () => {
    unfollow?.();
    unfollow = parts.chat.controller?.subscribe(() => {
      if (!stoppable()) drawPicks();
    });
  };
  follow();
  parts.chat.addEventListener("controller-change", follow);
  const titled = () => drawBar();
  parts.chat.addEventListener("title-change", titled);
  const stoppedHint = element("span", { className: "pane-stopped-hint" });
  const stoppedPicks = element("span", { className: "pane-stopped-picks" });
  // In the composer's place while the session is stopped: Continue starts a
  // new agent on the same conversation.
  const stoppedCard = element(
    "div",
    { slot: "composer", className: "pane-stopped" },
    element(
      "div",
      { className: "pane-stopped-words" },
      element("div", {}, "This session is stopped."),
      stoppedHint,
    ),
    stoppedPicks,
    continueButton,
    ...(parts.forget ? [forgetButton] : []),
  );
  const draw = () => {
    parts.chat.hidden = fileShown || (parts.native?.active() ?? false);
    if (parts.native) parts.native.element.hidden = fileShown || !parts.native.active();
    if (!stoppable()) drawPicks();
    if (!stoppable()) parts.chat.append(stoppedCard);
    else stoppedCard.remove();
    continueButton.hidden = parts.resume === undefined;
    continueButton.disabled = acting || session.state === "starting";
    continueButton.textContent = session.state === "starting" ? "Starting…" : "Continue";
    drawBar();
    frame.crumbs(sessionCrumbs(machine, session));
  };
  draw();
  choose(false);
  frame.center.replaceChildren(
    ...(ownBar ? [ownBar.element] : []),
    problem,
    ...(parts.native?.problem ? [parts.native.problem] : []),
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
      const made = overviewView(session, digest, parts.processes, [component], (image, images) =>
        showImage(image, images, parts.chat.imageActions ?? null),
      );
      overviews.push(made);
      stopDigest ??= parts.conversation?.((read) => {
        digest = read;
        for (const one of overviews) one.conversation(read);
      });
      return paused(made);
    }
    switch (component) {
      case "usage":
        return paused(closed(sessionUsage(session.agent, parts.work, parts.conversation)));
      case "machine":
        return paused(
          closed(
            machineStatus(
              parts.work,
              (...asked) => parts.run({ kind: "machine" }, ...asked),
              parts.show,
            ),
          ),
        );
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
  let panel: { layout: PanelLayout; details: Details } | undefined;
  // Kept from one layout to the next, so that what is typed or opened in a
  // view outlasts a change around it.
  const views = new Map<PanelComponent, DetailView>();
  const viewOf = (component: PanelComponent): DetailView => {
    const view = views.get(component) ?? make(component);
    views.set(component, view);
    return view;
  };
  /** Draws the panel in the kept layout, unless it is drawn so already; says whether it drew. */
  const drawPanel = (): boolean => {
    const layout = shownLayout(keptPanel(), has);
    if (panel && panelText(panel.layout) === panelText(layout)) return false;
    const chosen = panel ? tabAfter(panel.layout, panel.details.chosen(), layout) : 0;
    for (const one of views.values()) one.hide();
    panel = { layout, details: details(layout, viewOf, chosen) };
    frame.details.replaceChildren(panel.details.element);
    return true;
  };
  drawPanel();
  // Put aside, it reads nothing: it takes the layout up when it comes back.
  const unfollowPanel = followKeptPanel(() => {
    if (active) drawPanel();
  });
  frame.describes(true);
  return {
    rename: () => bar.rename(),
    active(on) {
      if (on === active) return;
      active = on;
      if (on && drawPanel()) return;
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
      unfollowPanel();
      parts.chat.removeEventListener("title-change", titled);
      parts.chat.removeEventListener("controller-change", follow);
      unfollow?.();
      stopDigest?.();
      for (const one of overviews) one.hide();
      for (const one of closing) one.close();
      work?.close();
      treeWork?.close();
      view?.close();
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
