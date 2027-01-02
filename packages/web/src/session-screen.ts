// A session as the page shows it: its tab, and a file opened beside it, in
// the content; an overview of it, its files, its changes and what extensions add about its
// worktree in the details, over how full its context is and its account's limits.

import { imageFile, type SessionConfigOption, settingPicks } from "@adroit-app/chat-core";
import type { ImageActions } from "@adroit-app/chat-ui";
import type { Files } from "@arto-app/markdown/wasm";
import { type ActivityReach, type ActivityView, activityView } from "./activity-view.ts";
import { sectionsOf } from "./added-sections.ts";
import type { RunCommand, ShowView } from "./added-view.ts";
import type { AskedPrompt } from "./asked-prompts.ts";
import { BranchWatch } from "./branch-watch.ts";
import { changedView } from "./changed-view.ts";
import { type ChangesView, changesView } from "./changes-view.ts";
import { reachedAt } from "./conversation-links.ts";
import { type Details, type DetailView, details } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element, type OpenWhere } from "./dom.ts";
import { ExchangeWatch, type MessageSource } from "./exchange-watch.ts";
import { type AddedPart, sectionPart } from "./extension-section.ts";
import type { FamilySource } from "./family-view.ts";
import type { CreateEntry } from "./file-creation.ts";
import type { EntryOperations } from "./file-operations.ts";
import { fileTree } from "./file-tree.ts";
import type { FileView } from "./file-view.ts";
import type { FolderImages } from "./folder-images.ts";
import type { FileReply } from "./folders.ts";
import { showImage } from "./image-preview.ts";
import { type ImagesView, imagesView } from "./images-view.ts";
import { keysIn } from "./keys.ts";
import { type LinksView, linksView } from "./links-view.ts";
import { machineStatus } from "./machine-status.ts";
import { type FindPeer, messagesView } from "./messages-view.ts";
import {
  followKeptPanel,
  keptPanel,
  type PanelComponent,
  type PanelLayout,
  type Placed,
  panelText,
  sectionComponent,
  sectionOf,
  shownLayout,
  shownMeters,
  tabAfter,
} from "./panel.ts";
import type { ProcessSource } from "./processes.ts";
import { type PromptsView, promptsView } from "./prompts-view.ts";
import { resumePicks, resumeValues, type StartValue } from "./resume-picks.ts";
import type { Reveal } from "./row-menu.ts";
import { sessionUsage } from "./session-usage.ts";
import { agentLabel, hasEnded, type Session, stageOf } from "./sessions.ts";
import { glyph, type Shell, type Winbar, type WinbarHandle } from "./shell.ts";
import { SignInRequired } from "./sign-in.ts";
import { type StatusView, statusView } from "./status-view.ts";
import { PlanWatch, type Tree as TimelineTree, unfinished } from "./timeline.ts";
import { tasksView, timelineView } from "./timeline-view.ts";
import { sessionCrumbs, sessionState, windowName } from "./tree-rows.ts";
import { winbarStrip } from "./winbar.ts";
import type { MenuEntry } from "./window-menu.ts";
import {
  type Added,
  addedAbout,
  type CommandReply,
  type FileChange,
  type Subject,
  type WorkWatch,
} from "./work.ts";

/** What a session's screen is made of, given by the page or by a story. */
export interface SessionParts {
  session: Session;
  /** What the session and others say to each other, and the sessions known here by their codes. */
  messages?: MessageSource;
  peer?: FindPeer;
  /** The sessions it may answer to or manage. */
  family?: FamilySource;
  timeline?(): Promise<TimelineTree[]>;
  /**
   * The session's conversation: an `<adroit-chat>`, which names it by
   * `sessionTitle` and holds the settings it last ran with.
   */
  chat: HTMLElement & {
    sessionTitle?: string;
    showEntry?(id: string): Promise<boolean>;
    showSubagent?(sessionId: string): boolean;
    showTerminal?(terminalId: string): boolean;
    /** The prompt whose part of the conversation is read, told of by `prompt-in-view-change`. */
    readonly promptInView?: string | null;
    draft?: string;
    attach?(files: Iterable<Blob>): void;
    focusInput?(): void;
    imageActions?: ImageActions | null;
    controller?: {
      state: { configOptions: readonly SessionConfigOption[] };
      subscribe(listener: () => void): () => void;
    } | null;
  };
  /** Tells what the conversation holds, as the Chat reads it; returns a function that stops it. */
  conversation?(seen: (digest: Digest) => void): () => void;
  /** The processes the session's agent started, read and stopped while its activity is shown. */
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
  /** Starts a session or a terminal in a folder of the files tree. */
  startIn?: { session(folder: string): void; terminal(folder: string): void };
  /** Shows what the files tree holds in the system's file manager. */
  reveal?: Reveal;
  /** Opens a new session's draft in the session's folder, holding `prompt` and `images`. */
  startWith?(prompt: string, images: File[]): void;
  /** Opens `path` in a view; `closed` is told when its close button is pressed. */
  openFile(path: string, closed: () => void): FileView;
  /** The images within the session's folder, given anew to `arrived` as they are read. */
  images?(arrived: (files: Files) => void): FolderImages;
  /** Brings the session to the front where the window may show something else in its place. */
  bringForward?(): void;
  /** Opens a file in the window's global content layout when provided. */
  showFile?(path: string, where: OpenWhere): void;
  /** Has an extension run its command about `subject`. */
  run(subject: Subject, extension: string, id: string, argument?: unknown): Promise<CommandReply>;
  /** Shows what a command answered. */
  show: ShowView;
  /** Puts the session to sleep, to go on when it is next asked something. */
  sleep?(): void;
  /** Ends the agent and keeps the session in the archive. */
  shut?(): Promise<void>;
  /** Deletes the closed session, after asking. */
  forget?(): void;
  /** Continues the agent's record in a running session. */
  /** Continues the stopped session, its new agent starting with `values`. */
  resume?(values: StartValue[]): Promise<void>;
  /** Runs the sign-in continuing the session waits for; whether it ended signed in. */
  signIn?(): Promise<boolean>;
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
  // A sight holds one look into a repository, so each view has a watch of its own.
  const watches: WorkWatch[] = [];
  const ownWatch = () => {
    let work: WorkWatch | undefined;
    return () => {
      if (work === undefined) {
        work = parts.work();
        watches.push(work);
      }
      return work;
    };
  };

  const problem = element("p", { className: "problem session-problem", role: "status" });
  const failed = (error: unknown, again?: () => void) => {
    problem.textContent = error instanceof Error ? error.message : String(error);
    if (!(error instanceof SignInRequired) || !parts.signIn) return;
    const signIn = element("button", { type: "button", className: "button" }, "Sign in");
    signIn.addEventListener("click", () => {
      void parts
        .signIn?.()
        .then((done) => {
          if (done && signIn.isConnected) again?.();
        })
        .catch(failed);
    });
    problem.append(" ", signIn);
  };
  let acting = false;
  /** Closes or continues the session, one at a time. */
  const act = (run: (() => Promise<void>) | undefined) => {
    if (run === undefined || acting || session.state === "starting") return;
    acting = true;
    problem.textContent = "";
    draw();
    void run()
      .catch((error: unknown) => failed(error, () => act(run)))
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
    const stage = stageOf(session);
    return [
      ...(parts.rename
        ? [{ label: "Rename", keys: keysIn("session.rename", "content"), run: () => bar.rename() }]
        : []),
      {
        label: "Copy name",
        run: () => void navigator.clipboard.writeText(windowName(session, parts.chat.sessionTitle)),
      },
      ...(native && !native.disabled ? [{ label: native.label, run: native.run }] : []),
      ...(stage === "running" && parts.sleep && session.state !== "starting"
        ? [
            {
              label: "Sleep",
              keys: keysIn("program.stop", "content"),
              run: () => parts.sleep?.(),
              last: true,
            },
          ]
        : []),
      ...(stage !== "closed" && parts.shut && session.state !== "starting"
        ? [
            {
              label: "Close session",
              keys: keysIn(stage === "running" ? "session.close" : "program.stop", "content"),
              run: () => act(parts.shut),
              last: true,
            },
          ]
        : []),
      ...(stage === "closed" && parts.forget
        ? [
            {
              label: "Delete session…",
              keys: keysIn("program.stop", "content"),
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
      mark: glyph(sessionState(session), 14, session.unread),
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
  const openFile = (path: string, where: OpenWhere) => {
    if (parts.showFile) {
      parts.showFile(path, where);
      return;
    }
    closeFile();
    view = parts.openFile(path, closeFile);
    content.append(view.element);
    choose(true);
  };

  /** Puts the conversation in sight, then has the Chat show something of it. */
  const inConversation = (show: () => void) => {
    parts.bringForward?.();
    if (fileShown) choose(false);
    if (parts.native?.active()) parts.native.back();
    show();
  };
  const { chat } = parts;
  const reach: ActivityReach = {
    entry: chat.showEntry && ((id) => inConversation(() => void chat.showEntry?.(id))),
    subagent: chat.showSubagent && ((id) => inConversation(() => void chat.showSubagent?.(id))),
    terminal: chat.showTerminal && ((id) => inConversation(() => void chat.showTerminal?.(id))),
  };

  /** Puts `prompt` in the composer, under what is already being written there. */
  const imagesSent = (prompt: AskedPrompt): File[] =>
    prompt.images.flatMap((image) => imageFile({ ...image, source: "message" }) ?? []);
  const editAgain = (prompt: AskedPrompt) =>
    inConversation(() => {
      const written = chat.draft?.trimEnd() ?? "";
      chat.draft = written === "" ? prompt.text : `${written}\n\n${prompt.text}`;
      chat.attach?.(imagesSent(prompt));
      chat.focusInput?.();
    });
  const servedAt = (url: string): string | undefined => {
    const { port, protocol } = new URL(url);
    const base = parts.processes?.address?.(Number(port || (protocol === "https:" ? 443 : 80)));
    return base === undefined ? undefined : reachedAt(url, base);
  };

  const continueButton = element(
    "button",
    { type: "button", className: "button primary" },
    "Continue",
  );
  const forgetButton = element("button", { type: "button", className: "button" }, "Delete…");
  forgetButton.addEventListener("click", () => parts.forget?.());
  const closeButton = element("button", { type: "button", className: "button" }, "Close");
  closeButton.addEventListener("click", () => act(parts.shut));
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
  const stoppedTitle = element("div", {});
  // In the composer's place once the agent has ended: Continue starts a new
  // one on the same conversation.
  const stoppedCard = element(
    "div",
    { slot: "composer", className: "pane-stopped" },
    element("div", { className: "pane-stopped-words" }, stoppedTitle, stoppedHint),
    stoppedPicks,
    element(
      "div",
      { className: "pane-stopped-actions" },
      continueButton,
      closeButton,
      forgetButton,
    ),
  );
  const draw = () => {
    parts.chat.hidden = fileShown || (parts.native?.active() ?? false);
    if (parts.native) parts.native.element.hidden = fileShown || !parts.native.active();
    if (!stoppable()) drawPicks();
    if (!stoppable()) parts.chat.append(stoppedCard);
    else stoppedCard.remove();
    const closed = stageOf(session) === "closed";
    stoppedTitle.textContent = closed ? "This session is closed." : "This session has ended.";
    closeButton.hidden = closed || parts.shut === undefined;
    closeButton.disabled = acting;
    forgetButton.hidden = !closed || parts.forget === undefined;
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
  const statuses: StatusView[] = [];
  const galleries: ImagesView[] = [];
  const activities: ActivityView[] = [];
  const asked: PromptsView[] = [];
  const linked: LinksView[] = [];
  const readingPrompt = () => {
    for (const one of asked) one.reading(parts.chat.promptInView ?? null);
  };
  parts.chat.addEventListener("prompt-in-view-change", readingPrompt);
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
  // What extensions add about the worktree is followed whether or not it is
  // in sight: whether there is any says which tabs there are.
  const worktree: Subject = { kind: "worktree", path: session.worktree };
  const addedParts = new Set<AddedPart>();
  let added: readonly Added[] = [];
  let addedWork: WorkWatch | undefined;
  const placedComponents = () => {
    const layout = keptPanel();
    return [...layout.tabs.flatMap((tab) => tab.components), ...layout.foot].map(
      (one) => one.component,
    );
  };
  const followAdded = (on: boolean) => {
    const wanted = on && placedComponents().some((one) => sectionOf(one) !== undefined);
    if (wanted === (addedWork !== undefined)) return;
    if (!wanted) {
      addedWork?.close();
      addedWork = undefined;
      return;
    }
    addedWork = parts.work();
    addedWork.watch((seen) => {
      added = addedAbout(seen, worktree);
      for (const one of addedParts) one.update(added);
      drawPanel();
    });
    addedWork.look({ subjects: [worktree], client: "web" });
  };
  // Followed whether or not it is in sight, as whether there is any says if it has a tab.
  const exchanged =
    parts.messages &&
    new ExchangeWatch(
      parts.messages,
      // A session just started has no code yet, and one continued has another id.
      (party) => party.session === session.id || party.code === session.code,
    );
  const followExchanges = (on: boolean) =>
    exchanged?.follow(on && placedComponents().includes("messages"));
  exchanged?.subscribe(() => drawPanel());
  const plan = parts.timeline && new PlanWatch(parts.timeline);
  const followPlan = (on: boolean) =>
    plan?.follow(on && placedComponents().some((one) => one === "timeline" || one === "tasks"));
  plan?.subscribe(() => drawPanel());
  const followAside = (on: boolean) => {
    followAdded(on);
    followExchanges(on);
    followPlan(on);
  };
  const branch = new BranchWatch(ownWatch(), cwd);
  const extensionPart = (component: PanelComponent): AddedPart | undefined => {
    const run = (...asked: Parameters<RunCommand>) => parts.run(worktree, ...asked);
    const section = sectionOf(component);
    return section === undefined
      ? undefined
      : sectionPart(sectionComponent(section.extension, section.id), run, parts.show);
  };
  const followDigest = () => {
    stopDigest ??= parts.conversation?.((read) => {
      digest = read;
      for (const one of statuses) one.conversation(read);
      for (const one of galleries) one.update(read.images);
      for (const one of activities) one.update(read.work, session.running);
      for (const one of asked) one.update(read.prompts);
      for (const one of linked) one.update(read.links);
    });
  };
  const make = (placed: Placed): DetailView => {
    const { component } = placed;
    if (component === "status") {
      const made = statusView(
        session,
        digest,
        branch,
        {
          entry: reach.entry,
          prompt: chat.focusInput && (() => inConversation(() => chat.focusInput?.())),
        },
        parts.family,
      );
      statuses.push(made);
      followDigest();
      return paused(closed(made));
    }
    if (component === "images") {
      const made = imagesView((image, images) =>
        showImage(image, images, parts.chat.imageActions ?? null),
      );
      galleries.push(made);
      made.update(digest?.images ?? []);
      followDigest();
      return paused(made);
    }
    if (component === "activity" || component === "running") {
      const made = activityView(parts.processes, reach, component === "running");
      activities.push(made);
      made.update(digest?.work ?? [], session.running);
      followDigest();
      return paused(made);
    }
    if (component === "prompts") {
      const { images } = parts;
      const made = promptsView(session.worktree, cwd, {
        ...(reach.entry ? { entry: reach.entry } : {}),
        // A stopped session has no composer to put it in.
        get edit() {
          return "draft" in chat && stoppable() ? editAgain : undefined;
        },
        ...(parts.startWith ? { anew: (one) => parts.startWith?.(one.text, imagesSent(one)) } : {}),
        file: openFile,
        ...(images
          ? {
              images: (arrived) => {
                const read = images(arrived);
                closing.push(read);
                return read.files;
              },
            }
          : {}),
      });
      asked.push(made);
      made.update(digest?.prompts ?? []);
      readingPrompt();
      followDigest();
      return paused(made);
    }
    if (component === "links") {
      const made = linksView(reach.entry, servedAt, parts.processes?.browse);
      linked.push(made);
      made.update(digest?.links ?? []);
      followDigest();
      return paused(made);
    }
    const part = extensionPart(component);
    if (part !== undefined) {
      addedParts.add(part);
      part.update(added);
      return part;
    }
    switch (component) {
      case "usage":
        return paused(
          closed(sessionUsage(session.agent, shownMeters(placed), parts.work, parts.conversation)),
        );
      case "machine":
        return paused(
          closed(
            machineStatus(
              shownMeters(placed),
              parts.work,
              (...asked) => parts.run({ kind: "machine" }, ...asked),
              parts.show,
            ),
          ),
        );
      case "files":
        return fileTree(
          ownWatch()(),
          cwd,
          openFile,
          parts.find,
          parts.createEntry,
          parts.operateEntries,
          {
            changes: () => (placesChanges() ? showChange : undefined),
            ...(parts.startIn ? { starts: parts.startIn } : {}),
            ...(parts.reveal ? { reveal: parts.reveal } : {}),
          },
        );
      case "changes": {
        const made = changesView(ownWatch()(), cwd);
        diffs.add(made);
        return made;
      }
      case "timeline":
        return plan ? paused(closed(timelineView(plan))) : missing(component);
      case "tasks":
        return plan
          ? paused(closed(tasksView(plan, () => leadTo("timeline"))))
          : missing(component);
      case "changed":
        return paused(closed(changedView(branch, ownWatch(), openFile)));
      case "messages":
        return exchanged ? paused(closed(messagesView(exchanged, parts.peer))) : missing(component);
    }
    return missing(component);
  };
  const has = (component: PanelComponent) =>
    (sectionOf(component) === undefined || sectionsOf(added).some((one) => one === component)) &&
    (component !== "messages" ||
      (exchanged?.told.exchanges.length ?? 0) > 0 ||
      exchanged?.told.imported === true) &&
    (component !== "timeline" || (plan?.told.trees.length ?? 0) > 0) &&
    (component !== "tasks" || unfinished(plan?.told.trees ?? []).length > 0);
  let panel: { layout: PanelLayout; details: Details } | undefined;
  // Kept from one layout to the next, so that what is typed or opened in a
  // view outlasts a change around it.
  const views = new Map<string, { placed: Placed; view: DetailView }>();
  const keyOf = (placed: Placed, slot: number | "foot") =>
    `${slot} ${placed.component} ${shownMeters(placed).join()}`;
  const viewOf = (placed: Placed, slot: number | "foot"): DetailView => {
    const key = keyOf(placed, slot);
    const held = views.get(key);
    if (held) return held.view;
    const layout = panel?.layout;
    const standing = new Set([
      ...(layout?.tabs.flatMap((tab) => tab.components.map((one) => keyOf(one, tab.id))) ?? []),
      ...(layout?.foot.map((one) => keyOf(one, "foot")) ?? []),
    ]);
    // One moved to another tab goes there as it stands.
    const moved = [...views].find(
      ([was, one]) =>
        !standing.has(was) &&
        one.placed.component === placed.component &&
        shownMeters(one.placed).join() === shownMeters(placed).join(),
    );
    if (moved) views.delete(moved[0]);
    const view = moved?.[1].view ?? make(placed);
    views.set(key, { placed, view });
    return view;
  };
  const diffs = new Set<ChangesView>();
  const tabOf = (component: PanelComponent) =>
    panel?.layout.tabs.findIndex((tab) =>
      tab.components.some((one) => one.component === component),
    ) ?? -1;
  /** Shows the tab that holds `component`; none when no tab does. */
  const leadTo = (component: PanelComponent): (() => void) | undefined => {
    if (tabOf(component) === -1) return undefined;
    return () => {
      const at = tabOf(component);
      if (at !== -1) panel?.details.choose(at);
    };
  };
  const placesChanges = () => tabOf("changes") !== -1;
  const showChange = (change: FileChange) => {
    const at = tabOf("changes");
    const tab = panel?.layout.tabs[at];
    const placed = tab?.components.find((one) => one.component === "changes");
    if (!panel || !tab || !placed) return;
    panel.details.choose(at);
    const view = viewOf(placed, tab.id);
    for (const one of diffs) if (one === view) one.open(change);
  };
  /** Draws the panel in the kept layout, unless it is drawn so already; says whether it drew. */
  const drawPanel = (): boolean => {
    const layout = shownLayout(keptPanel(), has);
    if (panel && panelText(panel.layout) === panelText(layout)) return false;
    const chosen = panel ? tabAfter(panel.layout, panel.details.chosen(), layout) : 0;
    for (const one of views.values()) one.view.hide();
    const focused = document.activeElement;
    const scrolled = frame.details.querySelector(".details-scroll:not([hidden])")?.scrollTop;
    // Told before the panel is drawn: a view is looked for among those of this layout.
    if (panel) panel.layout = layout;
    panel = { layout, details: details(layout, viewOf, chosen) };
    frame.details.replaceChildren(panel.details.element);
    // Views are kept, but taking them out of the page loses these.
    if (focused instanceof HTMLElement && frame.details.contains(focused))
      focused.focus({ preventScroll: true });
    const scroll = frame.details.querySelector(".details-scroll:not([hidden])");
    if (scroll && scrolled !== undefined) scroll.scrollTop = scrolled;
    return true;
  };
  drawPanel();
  // Put aside, it reads nothing: it takes the layout up when it comes back.
  followAside(true);
  const unfollowPanel = followKeptPanel(() => {
    if (!active) return;
    followAside(true);
    drawPanel();
  });
  frame.describes(true);
  return {
    rename: () => bar.rename(),
    active(on) {
      if (on === active) return;
      active = on;
      followAside(on);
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
      for (const one of statuses) one.update(next);
      for (const one of activities) one.update(digest?.work ?? [], next.running);
      for (const one of asked) one.update(digest?.prompts ?? []);
    },
    close() {
      unfollowPanel();
      exchanged?.follow(false);
      plan?.follow(false);
      parts.chat.removeEventListener("title-change", titled);
      parts.chat.removeEventListener("controller-change", follow);
      unfollow?.();
      stopDigest?.();
      parts.chat.removeEventListener("prompt-in-view-change", readingPrompt);
      for (const one of [...statuses, ...galleries, ...activities, ...asked, ...linked]) one.hide();
      for (const one of closing) one.close();
      for (const one of watches) one.close();
      addedWork?.close();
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
