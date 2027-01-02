// The browser page: pairs with the machine that serves it, then shows its
// sessions, and those of every other machine the browser paired with, in a
// tree beside the one chosen, as Adroit's window does.

import { systemOpener } from "@adroit-app/chat-core/host";
import "@adroit-app/chat-ui";
import type { AdroitChat } from "@adroit-app/chat-ui";
import {
  type NeovimLink,
  type NeovimNotice,
  type NeovimPrompt,
  neovimPrompt,
} from "@adroit-app/chat-ui/prompt-neovim";
import "./page.css";
import "./focus.css";
import "./mobile.css";
import { linkBlobs, sessionChat } from "@adroit/chat";
import { connect, generateCode, generateSecret, init, type Link, pair } from "@adroit/link";
import { type Invoke, linkHome, linkMachine } from "@adroit/link/shell";
import { getVersion } from "@tauri-apps/api/app";
import { addPluginListener, Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { RunCommand, ShowView } from "./added-view.ts";
import { inDesktopApp, layoutKept } from "./app-shell.ts";
import {
  openCachedConversation,
  type Preview,
  prepareConversationPreview,
  replayWhileOpen,
  resumeConversation,
} from "./cached-opening.ts";
import { type CarryBack, carryBack } from "./carry-back.ts";
import { draftPaths, machineHost, offerSessionPaths } from "./chat-host.ts";
import { offerImagePicker, offerWindowRequests, shellHost } from "./chat-window.ts";
import { choosingByTouch } from "./choosing-view.ts";
import { closeAsked, closeInsteadAsked } from "./close-all.ts";
import { type ContentView, content } from "./content.ts";
import { ConversationCache } from "./conversation-cache.ts";
import { conversationOpening } from "./conversation-opening.ts";
import { settleCopy } from "./copy-dialog.ts";
import { readCorrespondence, readImportedHistory } from "./correspondence.ts";
import { noticeExtra, tappedNotice } from "./desktop-notice.ts";
import { type Device, deviceCalled, loadDevice, pairingCode, saveDevice } from "./device.ts";
import { ConversationWatch } from "./digest.ts";
import { element, type OpenWhere } from "./dom.ts";
import {
  type DraftMachine,
  type DraftMachines,
  draftAddress,
  draftPlace,
  draftScreen,
} from "./draft.ts";
import { EditedFile } from "./edited-file.ts";
import {
  chosenEditor,
  type EditingReply,
  type EditingRequest,
  type Editor,
  keptEditor,
  OWN,
} from "./editors.ts";
import { Endings } from "./ending.ts";
import {
  DEFAULT,
  distinctNames,
  type Environment,
  type EnvironmentsReply,
  type EnvironmentsRequest,
  environmentKey,
  forgetGone,
  HIDDEN,
  hideEnvironment,
  keepTold,
  type Listed,
  listedHere,
  machineOf,
  NAMES,
  named,
  nameHere,
  showEnvironment,
  toldLast,
} from "./environments.ts";
import { watchEnvironments } from "./environments-watch.ts";
import { markDelegating } from "./family.ts";
import { type FileBar, fileBar } from "./file-bar.ts";
import { carryFiles } from "./file-carry.ts";
import { FileClipboard, type SystemFiles } from "./file-clipboard.ts";
import type { Clip } from "./file-operations.ts";
import { fileView } from "./file-view.ts";
import { shownFile, textKey, textsGone } from "./file-views.ts";
import { firstPromptPreview, showFirst } from "./first-prompt-preview.ts";
import { chooseFolder } from "./folder-dialog.ts";
import { type FolderImages, folderImages } from "./folder-images.ts";
import type { FilePlaces, FileReply } from "./folders.ts";
import { deleteArchivedAsked, deleteSessionAsked, deleteSessions } from "./forget.ts";
import { InitialPrompts, joinFirst } from "./initial-prompts.ts";
import { followKept } from "./kept-follow.ts";
import { useKeys } from "./kept-keys.ts";
import { ACTIONS, type Action, type Area, does, keysOf } from "./keys.ts";
import { KnownOptions } from "./known-options.ts";
import {
  describedBy,
  moveSession,
  openedFrom,
  type PageResource,
  panes,
  type Resource,
  resourceKey,
} from "./layout.ts";
import { keepLinked } from "./linked.ts";
import { keepOpened, keptOpened } from "./list-folds.ts";
import {
  addPrompts,
  askDialog,
  deleteAsked,
  environmentDialog,
  hideAsked,
  type MachineAdding,
  machineDialog,
  removeDialog,
  renameDialog,
} from "./machine-add.ts";
import { machineText, type Over, type TextReply } from "./machine-text.ts";
import { machineView } from "./machine-view.ts";
import {
  addMachine,
  at,
  deviceAddress,
  deviceName,
  linkAddress,
  loadMachines,
  MACHINES,
  type Machine,
  removeMachine,
  renameMachine,
  routed,
} from "./machines.ts";
import { heldEnvironments, type MachinesHere, type NearbyMachine } from "./machines-here.ts";
import { followKeptMarkdownImages, keptMarkdownImages, markdownPolicy } from "./markdown-images.ts";
import { followMenu } from "./menu.ts";
import { nativeSession } from "./native-session.ts";
import { NEOVIM_EVENT, neovimLink } from "./neovim-link.ts";
import { Notifier } from "./notifier.ts";
import { drawnText, openFile, shownAs } from "./opened.ts";
import { asksOutside, openLinksOutside, openLocalLinks } from "./outside-links.ts";
import { browserReaches, isLocal, pageName } from "./page-address.ts";
import { areaNow, bindKeys, type Row } from "./page-keys.ts";
import { pairScreen } from "./pair-screen.ts";
import { pairWhenAccepted } from "./pairing-attempt.ts";
import { pairingNotices } from "./pairing-notices.ts";
import { namedPeer, openPeer } from "./peers.ts";
import { type PickerFiles, pickable } from "./picker.ts";
import { showPicker } from "./picker-dialog.ts";
import { askProfiles } from "./profiles.ts";
import { bindPromptDraft, PromptDrafts } from "./prompt-drafts.ts";
import { followReactions } from "./reactions.ts";
import { relayReview } from "./relay-review.ts";
import { noteTerminalInput, relayReply } from "./relays.ts";
import { requestPolicy } from "./requests.ts";
import { type EnvironmentChange, type Reveal, revealLabel } from "./row-menu.ts";
import { bindRowMenu } from "./row-menu-dom.ts";
import { pageScrollbars } from "./scrollbars.ts";
import {
  type AskServer,
  type Restarted,
  restartAsked,
  restartServer,
  restartTerminalHost,
  restartTold,
  type ServerReply,
  serverBehind,
} from "./server.ts";
import { serverNotice } from "./server-notice.ts";
import { offerSessionLinks, sessionProvider } from "./session-mentions.ts";
import { movedAway, type SessionMove, SessionMoves } from "./session-moves.ts";
import { namePrompts } from "./session-names.ts";
import { readTarget } from "./session-reading.ts";
import { type SessionScreen, sessionScreen } from "./session-screen.ts";
import {
  defaultAgent,
  keepSessions,
  keptChoices,
  rememberAgentLabels,
  type Session,
  type SessionsReply,
  type SessionsWatch,
  stageOf,
  startAgents,
  type WorkedFolder,
  withoutContinued,
  workedSessions,
} from "./sessions.ts";
import { askSettings, type SettingsReply, type SettingsRequest } from "./settings.ts";
import {
  needsLink,
  refreshSettings,
  type SettingsPlace,
  settingsHref,
  settingsPlace,
  settingsScreen,
} from "./settings-page.ts";
import type { PairingReply } from "./settings-pairing.ts";
import {
  beSettingsWindow,
  isSettingsWindow,
  openSettingsWindow,
  showInWork,
  takeShownPlaces,
} from "./settings-window.ts";
import { type Shell, shell } from "./shell.ts";
import { newSessionHref, type Sidebar, sidebar } from "./sidebar.ts";
import { every, sidebarFrame } from "./sidebar-frame.ts";
import { NARROW_QUERY } from "./sides.ts";
import { profileSignIn, type SignIn, SignInRequired } from "./sign-in.ts";
import { answerSignIn } from "./sign-in-card.ts";
import {
  answerFrames,
  browserFrames,
  SCHEME_REQUEST,
  type SchemeRequest,
  schemeFrames,
} from "./site/frames.ts";
import { machineLabel } from "./site/origins.ts";
import { findFrames } from "./site/setup.ts";
import { Site } from "./site/site.ts";
import { completing, completions, recentFolders } from "./start-folders.ts";
import { status } from "./status-line.ts";
import { takeKept } from "./taken-name.ts";
import {
  keepTerminals,
  ledTo,
  type Terminal,
  type TerminalsReply,
  type TerminalsWatch,
  terminalId,
  terminalName,
  terminalsOver,
} from "./terminals.ts";
import { textEditor } from "./text-editor.ts";
import { applyFont, applyTheme, chatTheme, keptTheme, themeKind } from "./theme.ts";
import { readTimeline } from "./timeline.ts";
import { listedPrograms, type Listed as Program } from "./tree-programs.ts";
import {
  baseName,
  type Closable,
  type Headed,
  LINKING,
  machineName,
  needing,
  sessionName,
  standing,
  THIS_COMPUTER,
  windowName,
} from "./tree-rows.ts";
import { showsAgain, UnsettledPrompts } from "./unsettled.ts";
import { showView } from "./view-dialog.ts";
import { fitViewport, keepFocusUnzoomed } from "./viewport.ts";
import { Visits } from "./visits.ts";
import { WaitingNotices } from "./waiting-notices.ts";
import { type DrawPage, pageView } from "./web-page.ts";
import { WindowReadings } from "./window-readings.ts";
import { followKeptZoom, keptNotify, zoomBy } from "./window-settings.ts";
import {
  addedAbout,
  type Folders,
  runCommand,
  type Sight,
  type StartOffer,
  type WorkWatch,
  watchWork,
} from "./work.ts";
import { deleteWorktreeAsked } from "./worktree-delete.ts";

const app = document.getElementById("app") as HTMLElement;
const conversationCache = new ConversationCache();

/** What the header calls the machine that served the page: its host. */
// In the desktop app, its shell: the shell holds the links and the page asks
// it for them, with no key or pairing of the page's own.
const desktop: Invoke | undefined = inDesktopApp(globalThis) ? (invoke as Invoke) : undefined;
/** Whether the page is the desktop app's settings window, which shows the settings alone. */
const settingsWindow = desktop !== undefined && isSettingsWindow(getCurrentWindow().label);
// The desktop app's notifications have no listeners of their own; what is chosen is told here.
if (desktop)
  void addPluginListener("notification", "actionPerformed", (performed: unknown) => {
    const told = tappedNotice(performed, getCurrentWindow().label);
    const place = told && places.get(told.machine);
    if (!told || !place) return;
    const window = getCurrentWindow();
    // A minimized window ignores being focused until it is restored.
    void window.unminimize().then(() => window.setFocus());
    location.hash = on(place, `#/session/${encodeURIComponent(told.session)}`);
  }).catch((error: unknown) => console.debug("No notification can be chosen", error));
const opener = desktop ? systemOpener(shellHost(desktop)) : undefined;
/** Opens `url` in the system's browser, or a tab of the one the page is in. */
const browse = (url: string) => {
  if (!opener) return void window.open(url, "_blank", "noopener");
  opener
    .openLink(url)
    .catch((error: unknown) =>
      showView("The link could not be opened", element("p", {}, String(error))),
    );
};
if (desktop) openLinksOutside(document, location.origin, browse);
let homeName = machineName(location.hostname);
// The page's one link to the desktop app's Neovim, made as the first prompt is written in it.
let neovim: Promise<NeovimLink> | undefined;
// Runs one of the page's actions as its key would, once the keys are bound.
let runAction: (action: Action) => void = () => {};
takeKept(localStorage);
const promptDrafts = new PromptDrafts(localStorage);
// A session moved with its workspace leaves one environment's list and joins another's.
const sessionMoves = new SessionMoves();
const knownOptions = new KnownOptions(localStorage);
// Per window: another window's prompt on its way is not this one's to give back.
const unsettled = new UnsettledPrompts(sessionStorage);

/** Where this page's machine links browsers: the origin that served it. The desktop app's shell needs none. */
const homeUrl = desktop
  ? ""
  : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

/** A screen too narrow for the sides beside the content shows one at a time. */
const narrow = matchMedia(NARROW_QUERY);

/** How many times the page has moved, so a move overtaken draws nothing. */
let moves = 0;
/** The session the content shows, told of each change to it. */
let shownSession: SessionScreen | undefined;

let pendingRename: string | undefined;
/** A session to start, with the images its first prompt holds already. */
type DraftOffer = StartOffer & { images?: File[] };

/** A session an extension or an earlier prompt offered, for the start screen to fill its form with once. */
let offered: DraftOffer | undefined;
const draftOffers = new Map<string, DraftOffer>();

/** First prompts await host readiness independently of the visible tabs. */
const firstPrompts = new InitialPrompts();

/** The route to the start screen, where `offered` is taken. */
const NEW = "#/new";

/** One machine in this window: its one link, and the environments it holds. */
interface Held {
  /** Why it is not linked, while it is not. */
  unlinked?: string;
  /** Set once the window lists it no more. */
  gone?: boolean;
  /** The fingerprint of the machine's key. */
  server: string;
  name: string;
  url: string;
  /** Whether it is the page's own. */
  home: boolean;
  link?: Link;
  /** The environments it told it holds, last. */
  told: Environment[];
  /** Whether it has told them, or that it cannot, since the page opened. */
  asked: boolean;
  /** Those listed here, in the tree's order. */
  places: Place[];
  watch?: { close(): void };
  pairingNotices?: ReturnType<typeof pairingNotices>;
  serverNotice?: ReturnType<typeof serverNotice>;
  /** Its server said it restarts, and the window has not linked to it again. */
  restarting?: boolean;
}

/** One environment of a machine in this window, and what it last told. */
interface Place {
  /** What the page knows it by: the machine's fingerprint, with its id unless it is the default one. */
  key: string;
  id: string;
  machine: Held;
  /** What heads it in the tree. */
  heading: string;
  /** What it is called elsewhere: with its machine's name, where that has several. */
  name: string;
  /** Why the machine cannot use it, while it cannot. */
  problem?: string;
  /** What its prompt drafts are kept under. */
  drafts: string;
  /** The machine's link, its streams opened in this environment. */
  link?: Link;
  sessions: Session[];
  /** The folders sessions worked in, kept once the sessions are forgotten. */
  folders: WorkedFolder[];
  /** Whether the machine has listed its sessions since the page opened. */
  listed?: boolean;
  terminals: Terminal[];
  /** The terminals started from this page that the machine has yet to list. */
  startedTerminals: Set<string>;
  /** What waits for a terminal to be over, by the terminal's id. */
  terminalEnds: Map<string, (() => void)[]>;
  /** Told when a terminal of the machine ended, in which the user may have signed in. */
  maybeSignedIn: Set<() => void>;
  /** What looks at the sessions again once they were listed anew: the links to them in what is shown. */
  sessionLinks: Set<() => void>;
  tree: Sidebar;
  details: ReturnType<typeof machineView>;
  relayNotices?: ReturnType<typeof relayReview>;
  watch?: SessionsWatch;
  terminalWatch?: TerminalsWatch;
  work?: WorkWatch;
  /** The folders and the workspaces its tree lists the files and the worktrees of. */
  sight: Pick<Sight, "folders" | "worktrees">;
  /** Its scratch folder, once it told it. */
  scratch?: string;
  /** The worktrees linked to each workspace its tree shows. */
  worktrees: ReadonlyMap<string, readonly string[]>;
  /** The entries of the folders its tree shows the files of. */
  files: Folders;
}

/** Signing in, on a machine, to the account of the profile `agent` names. */
type SignInOn = (
  place: Place,
  link: Link,
  agent: () => string,
  revision?: () => string | undefined,
) => SignIn;

/** The fingerprint of the machine that served the page. */
let home = "";
const machines = new Map<string, Held>();
const places = new Map<string, Place>();

/** Every environment listed, in the tree's order. */
function everyPlace(): Place[] {
  return [...machines.values()].flatMap((machine) => machine.places);
}

/** The environment the page's address is in, and the place there. */
function here(): { place: Place | undefined; hash: string } {
  const { machine, hash } = routed(location.hash, home);
  return { place: places.get(machine), hash };
}

function hereKey(): string {
  return routed(location.hash, home).machine;
}

/** `hash`, a place in `place`, as the page's address. */
function on(place: Place, hash: string): string {
  return at(place.key, home, hash);
}

/** The session the page shows on `place`, if it is there. */
function shownId(place?: Place): string | undefined {
  const { place: current, hash } = here();
  if (place !== undefined && current !== place) return undefined;
  const id = /^#\/session\/(.+)$/.exec(hash)?.[1];
  return id === undefined ? undefined : decodeURIComponent(id);
}

function shownTerminal(place?: Place): string | undefined {
  const { place: current, hash } = here();
  if (place !== undefined && current !== place) return undefined;
  return terminalId(hash);
}

/** The path of the file the page's place `hash` edits, if it is one. */
function editPath(hash: string): string | undefined {
  const path = /^#\/edit\/(.+)$/.exec(hash)?.[1];
  try {
    return path === undefined ? undefined : decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

function everySession(): Session[] {
  return everyPlace().flatMap((place) => place.sessions);
}

const waitingNotices = new WeakMap<Place, WaitingNotices>();
// Marks, for every window of the page, whether this one is focused.
const focus = new Notifier(localStorage, undefined);
const notifiers = new Map<string, Notifier>();

/** What elects, among the windows watching `place`'s machine, the one that tells. */
function notifierOf(place: Place): Notifier {
  const made = notifiers.get(place.key) ?? new Notifier(localStorage, navigator.locks, place.key);
  notifiers.set(place.key, made);
  return made;
}

/** Tells the user, while the window is elsewhere, of sessions that came to need them. */
function tellWaiting(place: Place): void {
  if (settingsWindow) return;
  // What stands before the machine first lists its sessions is nothing new.
  if (!place.listed) return;
  const elected = notifierOf(place);
  const notices = waitingNotices.get(place) ?? new WaitingNotices();
  waitingNotices.set(place, notices);
  const told = notices.seen(place.sessions).filter((one) => keptNotify(one.need));
  if (told.length === 0 || document.hasFocus() || !elected.mayTell) return;
  if (!("Notification" in globalThis) || Notification.permission !== "granted") return;
  for (const one of told) {
    let shown: Notification;
    try {
      const options: NotificationOptions & { extra?: object } = {
        body: one.body,
        tag: `session:${one.session}`,
        // The desktop app tells what is chosen through its own listener, by this.
        ...(desktop
          ? {
              extra: noticeExtra(
                { machine: place.key, session: one.session },
                getCurrentWindow().label,
              ),
            }
          : {}),
      };
      shown = new Notification(one.title, options);
    } catch (error) {
      // Mobile browsers notify only through a service worker.
      console.debug("No notification could be shown", error);
      return;
    }
    // The desktop app's notifications are plain objects without listeners.
    shown.onclick = () => {
      window.focus();
      location.hash = on(place, `#/session/${encodeURIComponent(one.session)}`);
    };
  }
}

/** Opens `place`'s start screen with its form filled as `offer` has it. */
function startOffered(place: Place, offer: DraftOffer): void {
  offered = offer;
  const fresh = on(place, NEW);
  if (location.hash === fresh) dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = fresh;
}

/** Shows what a command answered, the session it offered starting on `place`'s start screen. */
function showOn(place: Place): ShowView {
  return (title, drawn, start) =>
    showView(
      title,
      drawn,
      start && {
        label: "Start a session on it",
        act() {
          startOffered(place, start);
        },
      },
    );
}

// How much of its split a step of `window.wider` and its kind gives the window.
const RESIZE_STEP = 0.05;

async function main(): Promise<void> {
  fitViewport(document.documentElement);
  keepFocusUnzoomed();
  pageScrollbars();
  await init();
  const given = pairingCode(location.hash);
  if (given !== undefined) history.replaceState(null, "", location.pathname + location.search);
  if (desktop) homeName = await desktop<string>("home_name");
  const device: Device = desktop
    ? { secret: new Uint8Array(), server: await desktopHome(desktop) }
    : (loadDevice(localStorage) ?? (await pairDevice(given)));
  home = device.server;
  applyTheme(keptTheme());
  applyFont();
  useKeys();
  let keysChanged: (() => void) | undefined;
  followKept(() => keysChanged?.());
  followKeptMarkdownImages();
  const frame = shell(localStorage, narrow);
  const choosingAView = choosingByTouch(frame.sidebar, narrow);
  if (desktop && settingsWindow) beSettingsWindow(desktop, frame.element);
  else if (desktop) {
    followKeptZoom();
    takeShownPlaces();
  }
  // The app's settings are a window of their own, not a page of this one.
  if (desktop)
    frame.settings.addEventListener("click", (event) => {
      event.preventDefault();
      runAction("settings.open");
    });
  addEventListener("focus", () => focus.focused());
  addEventListener("blur", () => focus.blurred());
  addEventListener("pagehide", () => focus.blurred());
  if (document.hasFocus()) focus.focused();
  // Notifications are asked for at the first press, as browsers want.
  if ("Notification" in globalThis && Notification.permission === "default")
    addEventListener("pointerdown", () => void Notification.requestPermission(), { once: true });
  /** The files open in Adroit's own editor, by what the layout knows each by. */
  const edited = new Map<string, EditedFile>();
  const visits = new Visits(localStorage);
  addEventListener("beforeunload", (event) => {
    if ([...edited.values()].some((file) => file.unsaved)) event.preventDefault();
  });
  let programs = new Map<string, Program[]>();
  const drawTrees = () => {
    const editing = contents.layout.tabs
      .flatMap((tab) => panes(tab.root))
      .flatMap(({ resource }) => (resource.kind === "edit" ? [resource] : []));
    programs = listedPrograms(
      [...places.values()].map(({ key, terminals, sessions, folders, scratch, worktrees }) => ({
        key,
        terminals,
        worktrees: [
          ...sessions.filter((one) => !one.scratch),
          ...folders.map(({ path }) => ({ workspace: path, worktree: path })),
          ...[...worktrees].flatMap(([workspace, linked]) =>
            linked.map((worktree) => ({ workspace, worktree })),
          ),
          ...(scratch === undefined
            ? []
            : [
                {
                  workspace: scratch,
                  worktree: scratch,
                  scratch: { root: scratch, directory: scratch, temporary: false },
                },
              ]),
        ],
      })),
      [...new Map(editing.map((one) => [resourceKey(one), one])).values()],
    );
    for (const place of places.values()) {
      const listed = (programs.get(place.key) ?? []).map((one) => ({
        ...one,
        address: addressOf(one.resource),
      }));
      place.tree.update(
        place.sessions,
        shownId(place),
        listed,
        listed.find((one) => one.address === location.hash)?.id,
        place.folders,
      );
      tellWaiting(place);
    }
    frame.standing(standing(everySession()));
  };
  /** Where the page shows `resource`, as its address. */
  const addressOf = (resource: Resource): string => {
    const named = "path" in resource ? resource.path : resource.id;
    const hash =
      resource.kind === "draft"
        ? named
        : resource.kind === "file"
          ? "#/"
          : `#/${resource.kind}/${encodeURIComponent(named)}`;
    return at(resource.machine, home, hash);
  };
  const sendInitial = (place: Place, listed: Session[]) => {
    const linked = place.link;
    if (!linked) return;
    void firstPrompts.flush(
      listed.filter((one) => one.state !== "starting").map((one) => one.id),
      async (id, prompt, key) => {
        const chat = await sessionChat(
          linked.open(`session/${id}`),
          linkBlobs(() => linked.open("blob"), id),
        );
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
            (error) => place.tree.error(String(error)),
          );
          return await send({ prompt, idempotencyKey: key });
        } finally {
          chat.close();
        }
      },
      (error) => place.tree.error(`Could not send the first prompt: ${String(error)}`),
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
        const place = places.get(resource.machine);
        if (!place) return;
        const target = readTarget(
          place.sessions.find((one) => one.id === resource.id),
          view.session?.conversationVisible() ?? false,
          document.visibilityState === "visible",
          document.hasFocus(),
        );
        const linked = place.link;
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
              place.link !== linked ||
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
  // The place a row of the tree or a key asked to open, until the page has moved to it.
  let opening: { hash: string; where: OpenWhere } | undefined;
  const contents = content(frame, {
    keep:
      layoutKept(desktop ? getCurrentWindow().label : undefined) === "local"
        ? localStorage
        : sessionStorage,
    key: `adroit.layout.${device.server}`,
    label(resource) {
      const place = places.get(resource.machine);
      if (resource.kind === "session") {
        const one = place?.sessions.find((session) => session.id === resource.id);
        return one?.title ?? one?.code ?? "Session";
      }
      if (resource.kind === "terminal") {
        const one = place?.terminals.find((terminal) => terminal.id === resource.id);
        if (one?.editing) return baseName(one.editing.path);
        return one ? terminalName(one) : "Terminal";
      }
      if (resource.kind === "page") return resource.title || pageName(resource.url);
      return "path" in resource ? baseName(resource.path) : "New session";
    },
    changed(layout) {
      const open = new Set(
        layout.tabs.flatMap((tab) => panes(tab.root)).map((pane) => resourceKey(pane.resource)),
      );
      // What was typed and not saved goes with the file to its viewer and back.
      const viewed = new Set(contents.resources().map(textKey));
      for (const [key, file] of edited)
        if (!open.has(key) && !(file.unsaved && viewed.has(key))) edited.delete(key);
    },
    closing(gone, close) {
      const names = textsGone(contents.resources(), gone).flatMap((key) => {
        const file = edited.get(key);
        return file?.unsaved && file.path !== undefined ? [baseName(file.path)] : [];
      });
      if (names.length === 0) return false;
      askDialog(
        {
          title: `Close ${new Intl.ListFormat("en").format(names)}`,
          body: "What you typed since the last save is lost.",
          go: "Close without saving",
          risk: "danger",
        },
        close,
      );
      return true;
    },
    selected(resource, view) {
      shownSession = view?.session;
      if (resource && resource.kind !== "draft") visits.add(resourceKey(resource));
      const place = resource && places.get(resource.machine);
      if (
        view?.waiting &&
        resource?.kind === "session" &&
        place?.sessions.some((one) => one.id === resource.id && one.state !== "starting")
      )
        queueMicrotask(() => {
          contents.each((one, current, paneId) => {
            if (one.kind === "session" && one.id === resource.id && current === view)
              contents.retry(paneId);
          });
        });
      const address = resource && place ? addressOf(resource) : "#/";
      if (location.hash !== address) history.replaceState(null, "", address);
      showDetails();
      drawTrees();
      markShownRead();
    },
    async mount(resource, pane, alive, shownFocused, signal) {
      const focused = () => shownFocused() && !choosingAView();
      const place = places.get(resource.machine);
      if (!place) {
        failed(pane, "This machine is no longer in this window");
        return;
      }
      const preview =
        resource.kind === "session"
          ? prepareConversationPreview({
              parent: pane.center,
              cache: conversationCache,
              machine: place.key,
              session: resource.id,
              current: alive,
              retry: () => location.reload(),
              signal,
            })
          : undefined;
      if (resource.kind === "page") return showPage(pane, place, resource);
      const linked = place.link;
      if (!linked) {
        if (resource.kind === "session") {
          const waiting = conversationOpening(pane.center);
          signal.addEventListener("abort", waiting.close, { once: true });
          return {
            close() {
              waiting.close();
              preview?.close();
            },
          };
        }
        pane.center.replaceChildren(
          element(
            "div",
            { className: "center-content note-page", role: "status" },
            `Linking to ${place.name}…`,
          ),
        );
        return;
      }
      const current = () => alive() && place.link === linked;
      if (resource.kind === "session")
        return showSession(
          pane,
          place,
          linked,
          resource.id,
          current,
          markShownRead,
          focused,
          (path, from, where) =>
            void openPath(place, path, where, {
              from: { kind: "session", machine: place.key, id: from },
            }).catch((error: unknown) => status.failed(`${baseName(path)} was not opened`, error)),
          (id) => contents.open({ kind: "session", machine: place.key, id }),
          (session) =>
            contents.retarget(pane.center, {
              kind: "session",
              machine: place.key,
              id: session.id,
            }),
          (session) => {
            const continued: Resource = { kind: "session", machine: place.key, id: session.id };
            const open = contents.layout.tabs
              .flatMap((tab) => panes(tab.root))
              .some((one) => resourceKey(one.resource) === resourceKey(continued));
            if (!open) contents.become(pane.center, continued);
            else if (focused()) contents.open(continued);
          },
          (id) => place.relayNotices?.review(id),
          (session) => sleepOn(place, session, "content"),
          (session) => deleteOn(place, session),
          signInOn,
          {
            session: (folder) => {
              location.hash = on(place, newSessionHref(folder));
            },
            terminal: (folder) =>
              void openTerminal(place, folder, []).catch((error: unknown) =>
                status.failed("The terminal could not be opened", error),
              ),
          },
          {
            tab: (url, from) =>
              openPage(place, url, { kind: "session", machine: place.key, id: from }),
            ...(onThisComputer(place.machine) ? { browser: browse } : {}),
          },
          signal,
          preview,
        );
      if (resource.kind === "terminal") {
        const { terminalScreen } = await import("./terminal-screen.ts");
        if (!current()) return;
        const terminal = place.terminals.find((one) => one.id === resource.id);
        const bar = barOf(pane, resource);
        let offered = false;
        const offerView = ({ editing }: Terminal) => {
          const holder = editing && places.get(editing.machine ?? place.key);
          if (offered || !holder) return;
          offered = true;
          offerViewer(bar, holder, editing.path, current);
        };
        const screen = terminalScreen(
          bar.pane,
          place.name,
          terminal ?? {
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
            terminalOver(place.key, resource.id);
          },
          focused,
          () => noteTerminalInput(linked, resource.id),
        );
        if (terminal) offerView(terminal);
        return {
          terminal: {
            ...screen,
            update(now) {
              screen.update(now);
              offerView(now);
            },
          },
          close: () => screen.close(),
          focus: () => screen.focus(),
          active: (on) => screen.active(on),
          opened: (now) => bar.opened(now),
        };
      }
      if (resource.kind === "file") {
        const bar = barOf(pane, resource);
        const typed = () => {
          const file = edited.get(textKey(resource) ?? "");
          return file?.unsaved ? file.text : undefined;
        };
        const file = fileView(
          (name) => linked.open(name),
          resource.path,
          () => contents.closePane(),
          undefined,
          {
            typed,
            offer: () =>
              bar.offer("Edit", () =>
                editInstead(place, resource.path, bar).catch((error: unknown) =>
                  status.failed(`${baseName(resource.path)} was not opened`, error),
                ),
              ),
          },
        );
        bar.pane.winbar?.({ name: baseName(resource.path) });
        pane.center.replaceChildren(file.element);
        pane.describes(false);
        return {
          close: () => file.close(),
          opened: (now) => bar.opened(now),
          unsent: () => typed() !== undefined,
        };
      }
      if (resource.kind === "edit") {
        const key = resourceKey(resource);
        let file = edited.get(key);
        if (!file) {
          const { path } = resource;
          // Asked on whichever link the machine has then, as what is typed outlives one.
          const files = machineText(async (request) => {
            if (!place.link) throw new Error(`${place.name} is not linked`);
            return place.link.ask<TextReply>("file", request);
          });
          const text = await files.read(path);
          if (!current()) return;
          file =
            edited.get(key) ??
            new EditedFile(files, path.slice(0, path.lastIndexOf("/")), path, text);
          edited.set(key, file);
        }
        const held = file;
        const editor = textEditor(held);
        const bar = barOf(pane, resource);
        bar.pane.winbar?.({ name: baseName(resource.path) });
        offerViewer(bar, place, resource.path, current);
        pane.center.replaceChildren(editor.element);
        pane.describes(false);
        if (focused()) editor.focus();
        return {
          close: () => editor.close(),
          focus: () => editor.focus(),
          opened: (now) => bar.opened(now),
          unsent: () => held.unsaved,
        };
      }
      const draft = await showDraft(
        pane,
        place,
        linked,
        alive,
        resource.id,
        focused,
        draftOffers.get(resource.id),
        sendInitial,
        (there, session) =>
          contents.become(pane.center, {
            kind: "session",
            machine: there.key,
            id: session.id,
          }),
        signInOn,
        (there, id) => contents.open({ kind: "session", machine: there.key, id }),
        {
          list: () =>
            everyPlace().map(({ key, name, problem, machine }) => {
              const unavailable =
                problem ?? (machine.link ? undefined : (machine.unlinked ?? "linking"));
              return { key, name, ...(unavailable === undefined ? {} : { unavailable }) };
            }),
          watch: machinesHere.watch,
          moved: (key, folder) =>
            contents.retarget(pane.center, {
              kind: "draft",
              machine: key,
              id: draftAddress(folder, draftsOn(key)),
            }),
        },
      );
      return {
        draft,
        unsent: () => draft?.unsent() ?? false,
        close() {
          draft?.close();
        },
        focus() {
          draft?.focus();
        },
      };
    },
  });
  addEventListener("focus", markShownRead);
  document.addEventListener("visibilitychange", markShownRead);
  document.addEventListener("close", markShownRead, true);
  addEventListener("resize", markShownRead);
  frame.element.addEventListener("contentvisibilitychange", markShownRead);

  /** The address each terminal closed as it ended gave way to, by its own. */
  const closedTo = new Map<string, string>();
  /** Whether the user went nowhere from `address`, though a terminal there may have closed. */
  const stillAt = (address: string) => ledTo(closedTo, address, location.hash);
  /** Closes the views of the terminal `id` of the place `machine`, which ended. */
  const terminalOver = (machine: string, id: string) => {
    const left = location.hash;
    contents.ended({ kind: "terminal", machine, id });
    if (location.hash !== left) closedTo.set(left, location.hash);
    const ends = places.get(machine)?.terminalEnds;
    for (const told of ends?.get(id) ?? []) told();
    ends?.delete(id);
  };
  /** Takes `terminal` in as started from this page, before the machine lists it. */
  const terminalStarted = (place: Place, terminal: Terminal) => {
    if (!place.terminals.some((one) => one.id === terminal.id))
      place.startedTerminals.add(terminal.id);
    place.terminals = [...place.terminals.filter((one) => one.id !== terminal.id), terminal];
  };
  /**
   * The folder chosen in the draft shown on `place`, empty for a scratch one;
   * its address goes on naming the one it opened with.
   */
  const shownDraftFolder = (place: Place): string | undefined =>
    contents.current?.machine === place.key ? contents.view?.draft?.folder() : undefined;
  /** The addresses of the drafts any tab shows on the place `machine`. */
  const draftsOn = (machine: string): string[] =>
    contents
      .resources()
      .flatMap((one) => (one.kind === "draft" && one.machine === machine ? [one.id] : []));
  /** Moves the page to `address`, opened at `where`. */
  const go = (address: string, where: OpenWhere) => {
    if (location.hash === address) {
      if (!choosingAView()) contents.focus();
      return;
    }
    opening = { hash: address, where };
    location.hash = address;
  };
  const showTerminal = (
    place: Place,
    terminal: Terminal,
    from: string,
    focus = true,
    where: OpenWhere = "tab",
  ) => {
    terminalStarted(place, terminal);
    drawTrees();
    if (focus && stillAt(from))
      go(on(place, `#/terminal/${encodeURIComponent(terminal.id)}`), where);
  };
  /** Signing in to the account of the profile `agent` names on `place`. */
  const signInOn: SignInOn = (place, linked, agent, revision) =>
    profileSignIn(
      (request) => askProfiles(linked.open("profiles"), request),
      agent,
      (terminal) => {
        if (place.link === linked) showTerminal(place, terminal, location.hash);
        return new Promise((over) => {
          const { terminalEnds: ends } = place;
          ends.set(terminal.id, [...(ends.get(terminal.id) ?? []), over]);
        });
      },
      (reason) => status.failed("The sign-in could not be opened", reason),
      revision,
      place.maybeSignedIn,
    );
  const openTerminal = async (
    place: Place,
    cwd: string | null,
    command: string[],
    focus: () => boolean = () => true,
    session?: string,
    where: OpenWhere = "tab",
  ): Promise<void> => {
    const linked = place.link;
    if (!linked) throw new Error(`${place.name} is not linked`);
    const from = location.hash;
    const directory =
      cwd === ""
        ? await scratchDirectory(linked, true)
        : (cwd ?? (await chooseDirectory(place, linked, place.sessions[0]?.worktree ?? "")));
    if (directory === null) return;
    const reply = await linked.ask<TerminalsReply>("terminals", {
      op: "start",
      cwd: directory,
      command,
      cols: 80,
      rows: 24,
      ...(session === undefined ? {} : { session }),
    });
    if (reply.op === "refused") throw new Error(reply.reason);
    if (reply.op !== "started")
      throw new Error("The machine did not answer with the started terminal");
    if (place.link === linked) showTerminal(place, reply.terminal, from, focus(), where);
  };
  /** The editors of the app's computer, which only the app reaches. */
  let editors: readonly Editor[] = [];
  const askEditing = async (request: EditingRequest, place = places.get(home)) => {
    const link = place?.link;
    if (!link) throw new Error(`${place?.name ?? "This computer"} is not linked`);
    const reply = await link.ask<EditingReply>("editing", request);
    if (reply.op === "refused") throw new Error(reply.reason);
    return reply;
  };
  const listEditors = async (): Promise<readonly Editor[]> => {
    const reply = await askEditing({ op: "editors" });
    editors = reply.op === "editors" ? reply.editors : [];
    return editors;
  };
  // The settings are in a window of their own, where an editor may have been turned on or off.
  if (desktop && !settingsWindow)
    addEventListener("focus", () => {
      if (places.get(home)?.link)
        void listEditors().catch((error: unknown) =>
          console.debug("The editors could not be listed", error),
        );
    });
  const carrying: CarryBack | undefined =
    desktop && !settingsWindow
      ? carryBack({
          async read(terminal) {
            const reply = await askEditing({ op: "read", terminal });
            if (reply.op !== "text") throw new Error("The copy was not read");
            return reply;
          },
          async write({ machine, path }, text, over: Over) {
            const place = places.get(machine);
            if (!place?.link) throw new Error(`${place?.name ?? "Its machine"} is not linked`);
            return place.link.ask<TextReply>("file", { op: "write_text", path, text, over });
          },
          async carried(terminal, version) {
            await askEditing({ op: "carried", terminal, version });
          },
          async discard(terminal) {
            await askEditing({ op: "discard", terminal });
          },
          settle: (copy) => settleCopy(copy, places.get(copy.machine)?.name ?? "its machine"),
          failed: ({ machine, path }, reason) =>
            status.failed(
              `${baseName(path)} is kept on this computer until ${places.get(machine)?.name ?? "its machine"} takes it`,
              reason,
            ),
        })
      : undefined;
  const watchCopies = async (link: Link) => {
    const stream = link.open("editing");
    await stream.sendJson({ op: "watch" });
    for (;;) {
      const reply = await stream.recvJson<EditingReply>();
      if (reply === undefined) return;
      if (reply.op === "copies") carrying?.seen(reply.copies);
    }
  };
  /** Whether the computer the window is on is `machine`, whose localhost its browser reaches then. */
  const onThisComputer = (machine: Held) =>
    machine.home && (desktop !== undefined || isLocal(location.href));
  /** Opens `url`, as the machine of `place` knows it, in a tab, unless one is at it already. */
  const openPage = (place: Place, url: string, from?: Resource) => {
    // What is served over https on localhost is not shown in a tab.
    const secure = url.startsWith("https:") && onThisComputer(place.machine);
    if (!isLocal(url) || secure) return browse(url);
    const shown = contents
      .resources()
      .find((one) => one.kind === "page" && one.machine === place.key && one.url === url);
    contents.open(
      shown ?? openedFrom({ kind: "page", machine: place.key, id: crypto.randomUUID(), url }, from),
      "tab",
    );
    if (narrow.matches) frame.toggle("sidebar", false, false);
  };
  const sites = new WeakMap<Held, Site>();
  const siteOf = (machine: Held): Site => {
    const known = sites.get(machine);
    if (known) return known;
    const made = new Site(() => machine.link);
    sites.set(machine, made);
    return made;
  };
  /** Where the frames are that this browser shows web pages in, which its page's server serves. */
  const framesHere = async () => {
    const server = machines.get(home);
    if (!server?.link) throw new Error(`${homeName} is not linked`);
    const reply = await server.link.ask<ServerReply>("server", {
      op: "sites",
      origin: location.origin,
    });
    if (reply.op !== "sites")
      throw new Error(reply.op === "refused" ? reply.reason : `it answered ${reply.op}`);
    const place = places.get(home);
    return findFrames(location.href, reply, {
      machine: server.name,
      settings: place ? on(place, settingsHref("general")) : settingsHref("general"),
      ask: async (request) => {
        if (!server.link) throw new Error(`${server.name} is not linked`);
        return server.link.ask<ServerReply>("server", request);
      },
    });
  };
  const drawPage = (machine: Held): DrawPage =>
    desktop
      ? schemeFrames(siteOf(machine), machine.server)
      : browserFrames(siteOf(machine), framesHere);
  if (desktop) {
    const answer = answerFrames(desktop, (label) => {
      const machine = [...machines.values()].find((one) => machineLabel(one.server) === label);
      return machine && siteOf(machine);
    });
    void getCurrentWebviewWindow().listen<SchemeRequest>(SCHEME_REQUEST, ({ payload }) =>
      answer(payload),
    );
  }
  const showPage = (pane: Shell, place: Place, opened: PageResource): ContentView => {
    let resource = opened;
    const bar = barOf(pane, resource);
    pane.describes(false);
    const view = pageView(
      {
        url: resource.url,
        machine: place.machine.name,
        moved({ url, title }) {
          const { title: _, ...rest } = resource;
          resource = { ...rest, url, ...(title ? { title } : {}) };
          drawn();
          contents.retarget(pane.center, resource);
        },
        opens: (url) => openPage(place, url, describedBy(resource)),
        browse,
        reaches: (url) => browserReaches(url, onThisComputer(place.machine)),
      },
      drawPage(place.machine),
    );
    const drawn = () =>
      bar.pane.winbar?.({
        name: resource.title || pageName(resource.url),
        menu: () => view.menu(),
      });
    drawn();
    pane.center.replaceChildren(view.element);
    return {
      close: () => view.close(),
      focus: () => view.focus(),
      relinked: () => view.relinked(),
      opened(now) {
        if (now.kind === "page") resource = now;
        bar.opened(now);
      },
    };
  };
  const barOf = (pane: Shell, resource: Resource) =>
    fileBar(pane, resource, (session) => contents.back(pane.center, session));
  /** Whether the file `path` of `place` is text with a drawn form, which its viewer shows. */
  const isDrawn = async (place: Place, path: string): Promise<boolean> => {
    const { link } = place;
    if (!link) return false;
    const file = await openFile((name) => link.open(name), path);
    file.close();
    return drawnText(shownAs(file.mimeType, file.size));
  };
  /** Shows `resource` in the pane `bar` is of, in place of the file's other view. */
  const turnTo = (bar: FileBar, resource: Resource) =>
    contents.become(bar.pane.center, openedFrom(resource, bar.from), !choosingAView());
  /** Offers the viewer from the editor in the pane `bar` is of, for a file drawn from its text. */
  const offerViewer = (bar: FileBar, place: Place, path: string, current: () => boolean) =>
    void isDrawn(place, path).then(
      (drawn) => {
        if (drawn && current())
          bar.offer("View", () => turnTo(bar, { kind: "file", machine: place.key, path }));
      },
      (error: unknown) => console.debug("The file has no view of its own", error),
    );
  /** The terminals `editor`, or any, runs in on the file `path` of `place`. */
  const runningEditors = (place: Place, path: string, editor?: Editor): Resource[] =>
    (programs.get(place.key) ?? [])
      .filter(
        (one) =>
          one.running &&
          one.editing?.path === path &&
          (editor === undefined || one.editor === editor.name),
      )
      .map((one) => one.resource);
  const readText = async (place: Place, path: string): Promise<TextReply> => {
    if (!place.link) throw new Error(`${place.name} is not linked`);
    return place.link.ask<TextReply>("file", { op: "read_text", path });
  };
  /** Starts `editor` on the file `path` of `place`, which holds `text`. */
  const startEditor = async (
    place: Place,
    path: string,
    editor: Editor,
    text: string,
  ): Promise<Resource> => {
    if (editor.id === OWN.id) return { kind: "edit", machine: place.key, path };
    const host = place.machine.home ? place : places.get(home);
    const reply = await askEditing(
      {
        op: "open",
        editor: editor.id,
        file: place.machine.home
          ? { on: "here", path }
          : { on: "elsewhere", machine: place.key, path, text },
        cols: 80,
        rows: 24,
      },
      host,
    );
    if (reply.op !== "opened" || !host) throw new Error("The editor was not opened");
    terminalStarted(host, reply.terminal);
    return { kind: "terminal", machine: host.key, id: reply.terminal.id };
  };
  /** Goes from the viewer in the pane `bar` is of to the editor files open in. */
  const editInstead = async (place: Place, path: string, bar: FileBar) => {
    const own: Resource = { kind: "edit", machine: place.key, path };
    const typed = () => edited.get(resourceKey(own))?.unsaved ?? false;
    if (typed()) return turnTo(bar, own);
    const editor = chosenEditor(editors, keptEditor(localStorage));
    const [running] = runningEditors(place, path, editor);
    if (running) return turnTo(bar, running);
    const read = await readText(place, path);
    if (read.op === "refused") throw new Error(read.reason);
    if (read.op !== "text") throw new Error("The file was not read");
    const started = await startEditor(place, path, editor, read.text);
    // Typed in another pane meanwhile, the text would go with this last view of it.
    turnTo(bar, typed() ? own : started);
  };
  /**
   * Opens the file `path` of `place`: in its viewer where it has a drawn form
   * or is not text, else in the editor files open in. `asked` names an editor
   * to open it in whatever its form, and `from` the session it is opened from.
   */
  const openPath = async (
    place: Place,
    path: string,
    where: OpenWhere,
    { editor: asked, from }: { editor?: string | undefined; from?: Resource } = {},
  ) => {
    const show = (resource: Resource) => {
      contents.open(openedFrom(resource, from), where);
      if (narrow.matches) frame.toggle("sidebar", false, false);
    };
    const viewer = { kind: "file", machine: place.key, path } as const;
    const editor = chosenEditor(editors, asked ?? keptEditor(localStorage));
    const [running] = runningEditors(place, path, editor);
    const shown =
      asked === undefined
        ? shownFile(viewer, runningEditors(place, path), contents.resources())
        : undefined;
    if (shown) return show(shown);
    if (running && (asked !== undefined || !place.link)) return show(running);
    const linked = place.link;
    const [read, drawn] = await Promise.all([
      readText(place, path).catch((error: unknown) =>
        console.debug("The file is shown, not edited", error),
      ),
      asked === undefined &&
        isDrawn(place, path).catch((error: unknown) => {
          console.debug("How the file is drawn is not known", error);
          return false;
        }),
    ]);
    if (!linked) throw new Error(`${place.name} is not linked`);
    if (place.link !== linked) return;
    if (read?.op !== "text" || drawn) return show(viewer);
    show(running ?? (await startEditor(place, path, editor, read.text)));
  };
  /** The terminal or editor of the tree row `row` of `place`, or else the one shown, while it runs. */
  const programAt = (place: Place, row: Row | undefined): Program | undefined => {
    if (row !== undefined)
      return programs.get(place.key)?.find((one) => one.id === row.terminal && one.running);
    const shown = contents.current;
    if (shown === undefined) return undefined;
    return [...programs.values()]
      .flat()
      .find((one) => one.running && resourceKey(one.resource) === resourceKey(shown));
  };
  const endings = new Endings(
    ({ title, lost, go }, yes, area) =>
      askDialog({ title, body: lost, go, risk: "danger" }, yes, { action: "program.stop", area }),
    (error) => status.failed("It was not ended", error),
  );
  const endProgram = (program: Program, area: Area) => {
    const { resource, host, id, editor } = program;
    if (resource.kind === "edit") {
      const close = () => contents.prune((one) => resourceKey(one) !== resourceKey(resource));
      return endings.press({
        key: resourceKey(resource),
        area,
        async end() {
          if (edited.get(resourceKey(resource))?.unsaved)
            return {
              title: `Close ${baseName(resource.path)}`,
              lost: "What you typed since the last save is lost.",
              go: "Close without saving",
            };
          close();
          return undefined;
        },
        async force() {
          close();
        },
      });
    }
    const ask = async (op: "stop_idle" | "stop") => {
      const link = places.get(host)?.link;
      if (!link) throw new Error("its machine is not linked");
      const reply = await link.ask<TerminalsReply>("terminals", { op, id });
      if (reply.op === "refused") throw new Error(reply.reason);
      if (reply.op === "stopped") terminalOver(host, id);
      return reply;
    };
    return endings.press({
      key: resourceKey(resource),
      area,
      async end() {
        const reply = await ask("stop_idle");
        if (reply.op !== "busy") return undefined;
        const running = editor ?? reply.program ?? "A program";
        return {
          title: `End ${editor === undefined ? terminalName(program) : program.title}`,
          lost: editor
            ? `${running} is still open in it, and changes not saved are lost.`
            : `${running} is still running in it, and ends with it.`,
          go: "End anyway",
        };
      },
      async force() {
        await ask("stop");
      },
    });
  };
  /** Closes what `closes` names of `place`; resolves with why what was not. */
  const closeOn = async (place: Place, closes: Closable): Promise<string[]> => {
    const listed = programs.get(place.key) ?? [];
    const ending = [...closes.terminals, ...closes.editors].flatMap(
      (id) => listed.find((one) => one.id === id) ?? [],
    );
    const own = new Set(
      ending.flatMap(({ resource }) => (resource.kind === "edit" ? [resourceKey(resource)] : [])),
    );
    contents.prune((one) => !own.has(resourceKey(one)));
    const stop = async (from: Place | undefined, stream: "sessions" | "terminals", id: string) => {
      if (!from?.link) throw new Error(`${from?.name ?? "Its machine"} is not linked`);
      const reply = await from.link.ask<SessionsReply | TerminalsReply>(stream, { op: "stop", id });
      if (reply.op === "refused") throw new Error(reply.reason);
    };
    const stopped = await Promise.allSettled([
      ...closes.sessions.map((id) => stop(place, "sessions", id)),
      ...ending
        .filter(({ resource }) => resource.kind === "terminal")
        .map(({ host, id }) => stop(places.get(host), "terminals", id)),
    ]);
    return stopped.flatMap((one) =>
      one.status === "rejected"
        ? [one.reason instanceof Error ? one.reason.message : String(one.reason)]
        : [],
    );
  };
  const closeAllOn = async (closing: readonly (readonly [Place, Closable])[]) => {
    const refused = (
      await Promise.all(closing.map(([place, closes]) => closeOn(place, closes)))
    ).flat();
    if (refused.length > 0) status.failed("Not everything was closed", refused.join("; "));
  };
  const tellPlaces = (place: Place) =>
    place.tree.places({
      ...(place.scratch === undefined ? {} : { scratch: place.scratch }),
      worktrees: new Map(
        [...place.worktrees].map(([path, linked]) => [path, linked.map((path) => ({ path }))]),
      ),
      files: place.files,
    });
  const deleteWorktreeOn = async (place: Place, path: string, name: string, closes: Closable) => {
    const refused = await closeOn(place, closes);
    if (refused.length > 0) throw new Error(refused.join("; "));
    if (!place.link) throw new Error(`${place.name} is not linked`);
    const reply = await place.link.ask<SessionsReply>("sessions", { op: "delete_worktree", path });
    if (reply.op === "refused") throw new Error(reply.reason);
    place.worktrees = new Map(
      [...place.worktrees].map(([of, linked]) => [of, linked.filter((one) => one !== path)]),
    );
    tellPlaces(place);
    status.say(`Deleted ${name}`);
  };
  const addWorkspaceTo = async (place: Place) => {
    const linked = place.link;
    if (!linked) throw new Error(`${place.name} is not linked`);
    const path = await chooseDirectory(place, linked, "", "The folder to add as a workspace");
    if (path === null) return;
    const reply = await linked.ask<SessionsReply>("sessions", { op: "add_folder", path });
    if (reply.op === "refused") throw new Error(reply.reason);
    // With nothing in it yet, it would rest folded.
    if (reply.op === "folder_added") place.tree.unfold(reply.path);
  };
  // The machine moves the workspace's sessions with it, or refuses and moves nothing.
  const moveWorkspace = async (from: Place, path: string, to: Place) => {
    const link = from.machine.link;
    if (!link) throw new Error(`${from.machine.name} is not linked`);
    const reply = await link.ask<EnvironmentsReply>("environments", {
      op: "move_workspace",
      from: from.id,
      to: to.id,
      path,
    });
    if (reply.op === "refused") throw new Error(reply.reason);
    if (reply.op !== "moved") return;
    to.tree.unfold(path);
    const recoded = reply.sessions.flatMap((session) =>
      session.was !== undefined && session.code !== undefined && session.was !== session.code
        ? [`session ${session.was} is now ${session.code}`]
        : [],
    );
    status.say([`Moved ${baseName(path)} to ${to.name}`, ...recoded].join("; "));
  };
  /** Shows a session that moved where it went, with its copy and its unsent text. */
  const following = new Set<string>();
  const followMove = (move: SessionMove) => {
    // Its panes show where it was until its copy has moved, and a list that
    // comes meanwhile would tell of the same move again.
    const key = `${move.from}\n${move.id}`;
    if (following.has(key)) return;
    following.add(key);
    void conversationCache.move(move.from, move.to, move.id).finally(() => {
      // Its prompt takes text until its pane is replaced, so its draft goes then.
      const from = places.get(move.from);
      const to = places.get(move.to);
      if (from && to) promptDrafts.move(from.drafts, to.drafts, move.id);
      contents.replace(moveSession(contents.layout, move.from, move.to, move.id));
      following.delete(key);
    });
  };
  const cloneNotices = element("div", { className: "clone-notices" });
  frame.element.append(cloneNotices);
  let picker: ReturnType<typeof showPicker> | undefined;
  let pickerOperation = 0;
  const scratchDraft = (place: Place, where: OpenWhere = "tab") => {
    // A draft being written for a folder chosen in it stays as it is, and another begins beside it.
    let written = false;
    contents.each((resource, { draft }) => {
      if (resource.kind !== "draft" || resource.id !== NEW || resource.machine !== place.key)
        return;
      if (draft?.unsent() && draft.folder() !== "") written = true;
      else draft?.scratch();
    });
    go(on(place, draftAddress("", written ? draftsOn(place.key) : [])), where);
  };
  // What the machines told the picker last, offered at once while it asks them again.
  const pickerFolders = new Map<string, readonly string[]>();
  const pickerFiles = new Map<string, PickerFiles>();
  const pickerHomes = new Map<string, string>();
  /** The folder what the window shows of `place` works in. */
  const shownFolder = (place: Place): string | undefined => {
    const shown = contents.current;
    if (shown?.machine !== place.key) return undefined;
    if (shown.kind === "session")
      return place.sessions.find((one) => one.id === shown.id)?.cwd || undefined;
    if (shown.kind === "terminal") {
      const one = place.terminals.find((terminal) => terminal.id === shown.id);
      // An editor of another machine's file runs here in no folder of its own.
      return (one?.editing?.machine === undefined ? one?.cwd : undefined) ?? undefined;
    }
    if ("path" in shown) return shown.path.slice(0, shown.path.lastIndexOf("/")) || "/";
    return shownDraftFolder(place) || undefined;
  };
  const pick = (place: Place) => {
    const linked = place.link;
    if (!linked) return;
    const operation = ++pickerOperation;
    picker?.close();
    const folder = shownFolder(place);
    const filesKey = JSON.stringify([place.key, folder]);
    const area = areaNow(frame);
    const offered = ACTIONS.filter(
      (action) =>
        pickable(action) &&
        (area === "files" || !/^(file|directory)\./.test(action)) &&
        (area === "editor" || action !== "editor.save") &&
        (desktop !== undefined || !action.startsWith("zoom.")),
    );
    const actions = [...offered, "session.scratch" as const].map((action) => {
      const keys = keysOf(action);
      return { action, does: does(action), ...(keys === undefined ? {} : { keys }) };
    });
    picker = showPicker({
      sources: () => {
        const files = pickerFiles.get(filesKey);
        const shown = contents.current;
        return {
          places: [place, ...everyPlace().filter((one) => one !== place)].map((one) => ({
            key: one.key,
            name: one.name,
            sessions: withoutContinued(one.sessions),
            programs: programs.get(one.key) ?? [],
            folders: [
              ...one.folders.map(({ path }) => path),
              ...(pickerFolders.get(one.key) ?? []),
            ],
            home: pickerHomes.get(one.key) ?? null,
          })),
          ...(files ? { files } : {}),
          actions,
          visited: visits.latest,
          ...(shown ? { shown: resourceKey(shown) } : {}),
        };
      },
      async load(changed) {
        let truncated = false;
        const asked = new Set<string>();
        const read = async (one: Place) => {
          const link = one.link;
          if (!link) return;
          // A machine's environments share its folders, which are offered once.
          const first = !asked.has(one.machine.server);
          asked.add(one.machine.server);
          const [listed, places] = await Promise.all([
            link.ask<FileReply>("file", { op: "list", hidden: false }),
            first ? machinePlaces(link) : undefined,
          ]);
          if (listed.op === "listed") pickerHomes.set(one.key, listed.path);
          pickerFolders.set(one.key, places ? [...places.folders, ...places.repositories] : []);
          truncated ||= places?.truncated ?? false;
          changed();
        };
        const readFiles = async () => {
          if (folder === undefined) return;
          const found = await linked.ask<FileReply>("file", { op: "find", path: folder });
          if (found.op !== "found") {
            pickerFiles.delete(filesKey);
            return;
          }
          pickerFiles.clear();
          pickerFiles.set(filesKey, { place: place.key, root: found.root, paths: found.files });
          truncated ||= found.truncated;
          changed();
        };
        const others = everyPlace().filter((one) => one !== place);
        await Promise.all([
          read(place),
          readFiles().catch((error: unknown) => console.debug("The picker offers no files", error)),
          // Another machine that does not answer keeps back only what is its own.
          ...others.map((one) =>
            read(one).catch((error: unknown) =>
              console.debug(`The folders of ${one.name} are not offered`, error),
            ),
          ),
        ]);
        return { truncated };
      },
      list: (path, hidden) => linked.ask<FileReply>("file", { op: "list", path, hidden }),
      browse() {
        void chooseDirectory(place, linked, place.sessions[0]?.cwd ?? "").then((path) => {
          if (path !== null && place.link === linked)
            location.hash = on(place, newSessionHref(path));
        });
      },
      async repositories(query) {
        if (place.link !== linked) return { handled: false, choices: [], truncated: false };
        const reply = await linked.ask<FileReply>("file", { op: "repository_choices", query });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "repository_choices")
          throw new Error("The machine did not answer with a repository");
        return reply;
      },
      async scratch(command, current) {
        if (place.link !== linked) throw new Error("The machine is no longer linked");
        const from = location.hash;
        const cwd = await scratchDirectory(linked, true);
        const active = () =>
          current() && place.link === linked && operation === pickerOperation && stillAt(from);
        if (!active()) return;
        await openTerminal(place, cwd, command, active);
      },
      async clone(target, command, current) {
        if (place.link !== linked) throw new Error("The machine is no longer linked");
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
            place.link === linked &&
            stillAt(from)
          ) {
            if (command === null) location.hash = on(place, newSessionHref(reply.path));
            else
              await openTerminal(
                place,
                reply.path,
                command,
                () => current() && operation === pickerOperation && place.link === linked,
              );
          }
          return;
        }
        if (reply.op !== "cloning") throw new Error("The machine did not start the clone");
        const permitted = current() && operation === pickerOperation;
        if (place.link === linked) showTerminal(place, reply.terminal, from, permitted);
        const href = on(place, `#/terminal/${encodeURIComponent(reply.terminal.id)}`);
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
          while (place.link === linked) {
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
              place.link === linked &&
              stillAt(href) &&
              !document.querySelector("dialog[open]")
            ) {
              if (command === null) location.hash = on(place, newSessionHref(status.path));
              else
                await openTerminal(
                  place,
                  status.path,
                  command,
                  () =>
                    permitted &&
                    operation === pickerOperation &&
                    place.link === linked &&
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
        if (row.kind === "action") return runAction(row.action);
        if (row.kind === "scratch") return scratchDraft(place);
        if (row.kind === "program") return go(addressOf(row.program.resource), "tab");
        const there = places.get(row.place);
        if (!there) return;
        if (row.kind === "session") go(on(there, `#/session/${encodeURIComponent(row.id)}`), "tab");
        else if (row.kind === "page") openPage(there, row.url);
        else if (row.kind === "folder" && row.cwd !== null)
          go(on(there, newSessionHref(row.cwd)), "tab");
        else if (row.kind === "file")
          openPath(there, row.file, "tab").catch((error: unknown) =>
            status.failed(`${row.title} could not be opened`, error),
          );
      },
      terminal: async (key, cwd, command) => {
        const there = places.get(key);
        if (!there) throw new Error("The environment is no longer in this window");
        await openTerminal(there, cwd, command);
      },
      closed() {
        picker = undefined;
      },
    });
  };
  /** The machine the page is on, or the page's own when it is on none it knows. */
  const current = (): Place => here().place ?? (places.get(home) as Place);
  /** The machine whose row the tree's cursor is on, which the details then describe. */
  let selected: Place | undefined;
  const showDetails = () => {
    const described = selected ?? current();
    frame.settings.href = on(current(), "#/settings");
    for (const place of places.values()) place.details.shown(place === described);
  };
  const everyEnvironment = sidebarFrame({
    find: () => pick(current()),
    storage: localStorage,
    addEnvironment: () => addEnvironmentTo(current().machine.server),
    addMachine: () => machineDialog(addingMachine(), machinesHere),
    machines: () => {
      const shown = on(current(), "#/settings/machines");
      if (desktop) openSettingsWindow(desktop, shown, current().name);
      else location.hash = shown;
    },
    closeAll(closes) {
      const closing = everyPlace().flatMap((place) => {
        const held = closes.get(place.tree);
        return held ? [[place, held] as const] : [];
      });
      askDialog(
        closeAsked("every environment", every([...closes.values()])),
        () => void closeAllOn(closing),
      );
    },
    deleteArchived: (archived) =>
      deleteArchivedOn(
        "the archived sessions of every environment",
        everyPlace().flatMap((place) => {
          const ids = archived.get(place.tree);
          return ids ? [[place, ids] as const] : [];
        }),
      ),
  });
  const trees = everyEnvironment.element;
  /** Lists the machines the browser's list holds, as it names them, and no others. */
  const joinListed = () => {
    const kept = loadMachines(localStorage);
    for (const machine of kept) {
      const held = machines.get(machine.server);
      if (!held) {
        void conversationCache.allowMachine(machine.server);
        join(machine);
      } else if (!held.home) {
        held.url = machine.address;
        if (held.name !== machine.name) called(held, machine.name);
      }
    }
    for (const held of [...machines.values()])
      if (!held.home && kept.every((one) => one.server !== held.server)) drop(held);
  };
  /** Draws the Removed settings again, where they are shown, as what they list changed. */
  const showRemoved = () => {
    if (settingsPlace(here().hash) === "removed") void route();
  };
  const listAgain = () => {
    for (const machine of machines.values()) list(machine);
  };
  // A machine added, renamed or removed in another window of this browser is so here too.
  addEventListener("storage", (event) => {
    if (event.key === MACHINES) joinListed();
    if (event.key === HIDDEN || event.key === NAMES) listAgain();
    showRemoved();
  });
  const select = (row: Element | null) => {
    const machine = row?.closest(".list-row.environment")?.closest<HTMLElement>("[data-machine]")
      ?.dataset.machine;
    const next = machine === undefined ? undefined : places.get(machine);
    if (next === selected) return;
    selected = next;
    frame.selects(next !== undefined);
    showDetails();
  };
  // Focus going into the details keeps the machine they describe, so its
  // buttons can be used; focus anywhere else lets it go.
  document.addEventListener("focusin", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && trees.contains(target)) select(target);
    else if (!(target && frame.details.parentElement?.contains(target))) select(null);
  });
  const addingMachine = (added?: (server: string) => void): MachineAdding => ({
    ...(desktop ? addingByShell(desktop) : addingByPage(device.secret)),
    added(machine) {
      if (machine.server === home) return;
      addMachine(localStorage, machine);
      void conversationCache.allowMachine(machine.server);
      const kept = machines.get(machine.server);
      if (kept) kept.url = machine.address;
      else join(machine);
      showRemoved();
      added?.(machine.server);
    },
  });
  const followers = new Set<() => void>();
  const tellFollowers = () => {
    for (const follower of followers) follower();
  };
  const held = (server: string, act: (machine: Held) => void) => {
    const machine = machines.get(server);
    if (machine) act(machine);
  };
  const machinesHere: MachinesHere = {
    list: () =>
      [...machines.values()].map((machine) => ({
        server: machine.server,
        name: machine.name,
        home: machine.home,
        ...(machine.home ? {} : { address: machine.url }),
        ...(machine.link ? {} : { unlinked: machine.unlinked ?? "linking" }),
        environments: heldEnvironments(localStorage, machine.server, machine.told),
      })),
    watch(changed) {
      followers.add(changed);
      return () => followers.delete(changed);
    },
    ...(desktop ? { nearby: () => desktop<NearbyMachine[]>("nearby_machines") } : {}),
    addMachine: (found, added) => machineDialog(addingMachine(added), machinesHere, found),
    addEnvironment: (server) => addEnvironmentTo(server ?? current().machine.server),
    async makeEnvironment(server, id, name) {
      const machine = machines.get(server);
      if (!machine) return "The machine is no longer listed";
      return askEnvironments(machine, { op: "add", id, name });
    },
    showEnvironment: (server, id, shown) =>
      held(server, (machine) => {
        const one = machine.told.find((told) => told.id === id);
        if (shown) showEnvironment(localStorage, server, id);
        else if (one)
          hideEnvironment(localStorage, {
            server,
            id,
            name: named(localStorage, server, one),
            machine: machine.name,
          });
        list(machine);
        showRemoved();
      }),
    rename: (server) => held(server, renameOn),
    remove: (server) => held(server, removeOn),
  };
  const addEnvironmentTo = (server: string) =>
    environmentDialog(machinesHere, server, (on, id) => {
      // The settings window shows only settings, and lists the new one there.
      if (!settingsWindow) location.hash = at(environmentKey(on, id), home, newSessionHref());
    });
  frame.sidebar.append(
    trees,
    addPrompts({
      environment: () => addEnvironmentTo(current().machine.server),
      machine: () => machineDialog(addingMachine(), machinesHere),
    }),
  );
  const drawRestarting = () =>
    frame.restarting(
      [...machines.values()].filter((machine) => machine.restarting).map((machine) => machine.name),
    );
  const restartOn = (machine: Held, what: Restarted) => {
    const tell = (refused?: string) => {
      const told = restartTold(what, machine.name, refused);
      if (told !== undefined) status.say(told);
    };
    askDialog(restartAsked(what, machine.name), () => {
      const link = machine.link;
      if (!link) {
        tell("it is not linked");
        return;
      }
      const asked: AskServer = (request) => link.ask<ServerReply>("server", request);
      void (what === "server" ? restartServer(asked) : restartTerminalHost(asked)).then(
        (refused) => {
          if (what === "server" && refused === undefined) {
            machine.restarting = true;
            drawRestarting();
          }
          tell(refused);
        },
      );
    });
  };
  /** Ends the agent of the session `id` of `place`, and keeps the session in the archive. */
  const shutOn = async (place: Place, id: string): Promise<void> => {
    if (!place.link) throw new Error(`${place.name} is not linked`);
    const reply = await place.link.ask<SessionsReply>("sessions", { op: "stop", id });
    if (reply.op === "refused") throw new Error(reply.reason);
  };
  const shut = (place: Place, id: string) =>
    void shutOn(place, id).catch((error: unknown) =>
      status.failed("The session was not closed", error),
    );
  /** Has `session` of `place` go on in a folder the user chooses, or stay where it is. */
  const moveTo = async (place: Place, session: Session): Promise<void> => {
    const linked = place.link;
    if (!linked) throw new Error(`${place.name} is not linked`);
    const cwd = await chooseDirectory(
      place,
      linked,
      session.cwd,
      "The folder to move the session to",
    );
    if (cwd === null || cwd === session.cwd) return;
    const reply = await linked.ask<SessionsReply>("sessions", { op: "move", id: session.id, cwd });
    if (reply.op === "refused") throw new Error(reply.reason);
    if (reply.op !== "moved") throw new Error("The machine did not answer with the moved session");
    status.say(`Moved ${windowName(session)} to ${baseName(reply.session.cwd)}`);
  };
  /** Puts `session` of `place` to sleep, and asks to close it instead where it cannot sleep. */
  const sleepOn = (place: Place, session: Session, area: Area) =>
    void endings.press({
      key: `session:${place.key}:${session.id}`,
      area,
      async end() {
        if (!place.link) throw new Error(`${place.name} is not linked`);
        const reply = await place.link.ask<SessionsReply>("sessions", {
          op: "sleep",
          id: session.id,
        });
        return reply.op === "refused"
          ? closeInsteadAsked(windowName(session), reply.reason)
          : undefined;
      },
      force: () => shutOn(place, session.id),
    });
  /** Deletes the sessions `ids` of `place`; resolves with why any was not. */
  const deleteIn = async (place: Place, ids: readonly string[]): Promise<string[]> => {
    const link = place.link;
    if (!link) return [`${place.name} is not linked`];
    const { deleted, refused } = await deleteSessions(
      (request) => link.ask<SessionsReply>("sessions", request),
      ids,
    );
    for (const id of deleted) void conversationCache.remove(place.key, id);
    contents.prune(
      (one) => !(one.kind === "session" && one.machine === place.key && deleted.includes(one.id)),
    );
    return refused;
  };
  const deleteOn = (place: Place, session: Session) =>
    askDialog(deleteSessionAsked(windowName(session)), () => {
      void deleteIn(place, [session.id]).then(([refused]) => {
        if (refused !== undefined) status.failed("The session was not deleted", refused);
      });
    });
  const deleteArchivedOn = (
    which: string,
    archived: readonly (readonly [Place, readonly string[]])[],
  ) => {
    const count = archived.reduce((all, [, ids]) => all + ids.length, 0);
    askDialog(deleteArchivedAsked(which, count), () => {
      void Promise.all(archived.map(([place, ids]) => deleteIn(place, ids))).then((every) => {
        const refused = every.flat();
        if (refused.length > 0) status.failed("Not every session was deleted", refused.join("; "));
      });
    });
  };
  const join = (added: Machine & { home?: boolean }) => {
    const machine: Held = {
      server: added.server,
      name: added.name,
      url: added.address,
      home: added.home === true,
      told: toldLast(localStorage, added.server),
      asked: false,
      places: [],
    };
    machines.set(machine.server, machine);
    list(machine);
    void keepLinked({
      connect: () => {
        if (!desktop) return connect(machine.url, device.secret, machine.server);
        return machine.home ? linkHome(desktop) : linkMachine(desktop, machine.url, machine.server);
      },
      linked: (made) => linkedMachine(machine, made),
      lost: (reason) => lostMachine(machine, reason),
      failed: (reason) => {
        machine.unlinked = reason;
        for (const place of machine.places) place.tree.linked(place.problem ?? reason);
        tellFollowers();
      },
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      over: () => machine.gone === true,
    });
  };
  const called = (machine: Held, name: string) => {
    machine.name = name;
    drawRestarting();
    list(machine);
  };
  const renameOn = (machine: Held) =>
    renameDialog(machine.name, (name) => {
      renameMachine(localStorage, machine.server, name);
      called(machine, name);
    });
  /** Takes a machine the browser lists no more out of the window, with every view and link of it. */
  const drop = (machine: Held) => {
    machine.gone = true;
    machines.delete(machine.server);
    machine.link?.close();
    lostMachine(machine, "removed");
    for (const place of machine.places) leave(place);
    machine.places = [];
    listTrees();
    showDetails();
    drawTrees();
    drawRestarting();
    tellFollowers();
  };
  const removeOn = (machine: Held) =>
    removeDialog(machine.name, () => {
      removeMachine(localStorage, machine.server);
      drop(machine);
    });
  /** What `machine` is to the window: a page opened at another machine's address runs on neither. */
  const seenFrom = (machine: Held): Headed["seen"] => {
    if (!machine.home) return "remote";
    return desktop || homeName === THIS_COMPUTER ? "here" : "serving";
  };
  /** Puts an environment of `machine` in the window. */
  const enter = (machine: Held, listed: Listed): Place => {
    const { id, key } = listed;
    const runOnMachine: RunCommand = async (extension, command, argument) => {
      if (!place.link) return { op: "refused", reason: `${place.name} is not linked` };
      return runCommand(
        place.link.open("command"),
        extension,
        command,
        { kind: "machine" },
        argument,
      );
    };
    const details = machineView(
      frame,
      listed.title,
      runOnMachine,
      (title, drawn, start) => showOn(place)(title, drawn, start),
      () => restartOn(machine, "server"),
    );
    const tree = sidebar(
      Date.now,
      { name: listed.name },
      () => scratchDraft(place),
      {
        at: (hash) => at(key, home, hash),
        open: go,
        hideFolder(path) {
          const link = place.link;
          if (!link) {
            status.failed("The folder was not removed", `${place.name} is not linked`);
            return;
          }
          void link.ask<SessionsReply>("sessions", { op: "hide_folder", path }).then(
            (reply) => {
              if (reply.op === "refused") status.failed("The folder was not removed", reply.reason);
            },
            (error: unknown) => status.failed("The folder was not removed", error),
          );
        },
        elsewhere() {
          const others = machine.places.filter((one) => one !== place && !one.problem);
          const names = distinctNames(others.map((one) => ({ id: one.id, name: one.heading })));
          return others.map((one, at) => ({ key: one.key, name: names[at] ?? one.heading }));
        },
        moveFolder(path, to) {
          const other = machine.places.find((one) => one.key === to);
          void (
            other
              ? moveWorkspace(place, path, other)
              : Promise.reject(new Error("the environment is no longer listed"))
          ).catch((error: unknown) => status.failed(`${baseName(path)} was not moved`, error));
        },
        addWorkspace: () =>
          void addWorkspaceTo(place).catch((error: unknown) =>
            status.failed("The workspace was not added", error),
          ),
        closeAll: (name, closes) =>
          askDialog(closeAsked(name, closes), () => void closeAllOn([[place, closes]])),
        deleteArchived: (which, ids) => deleteArchivedOn(which, [[place, ids]]),
        deleteWorktree: (path, name, closes) =>
          askDialog(
            deleteWorktreeAsked(name, closes),
            () =>
              void deleteWorktreeOn(place, path, name, closes).catch((error: unknown) =>
                status.failed(`${name} was not deleted`, error),
              ),
          ),
        openFile: (path, where, editor) =>
          void openPath(place, path, where, { editor }).catch((error: unknown) =>
            status.failed(`${baseName(path)} was not opened`, error),
          ),
        editors() {
          const unasked = chosenEditor(editors, keptEditor(localStorage));
          return [OWN, ...editors].filter((one) => one.id !== unasked.id);
        },
        looks(sight) {
          place.sight = sight;
          place.work?.look(sight);
        },
        // The machine is renamed and removed where its default environment is headed.
        ...(machine.home || id !== DEFAULT
          ? {}
          : { rename: () => renameOn(machine), remove: () => removeOn(machine) }),
      },
      {
        kept: () => keptOpened(localStorage, key),
        keep: (opened) => keepOpened(localStorage, key, opened),
      },
    );
    const place: Place = {
      key,
      id,
      machine,
      heading: listed.name,
      name: listed.title,
      drafts: machine.home && id === DEFAULT ? homeName : key,
      sessions: [],
      folders: [],
      terminals: [],
      startedTerminals: new Set(),
      terminalEnds: new Map(),
      maybeSignedIn: new Set(),
      sessionLinks: new Set(),
      sight: { folders: [], worktrees: [] },
      worktrees: new Map(),
      files: new Map(),
      tree,
      details,
    };
    tree.element.dataset.machine = tree.waiting.dataset.machine = key;
    places.set(key, place);
    // One removed and listed again keeps copies of its conversations again.
    if (id !== DEFAULT) void conversationCache.allowMachine(key);
    place.tree.linked(LINKING);
    return place;
  };
  /** Takes an environment no longer listed out of the window. */
  const leave = (place: Place) => {
    lost(place, "removed");
    if (selected === place) selected = undefined;
    const shown = hereKey() === place.key;
    // The settings stay open on what is left, as most are not of one environment alone.
    const settings = settingsPlace(here().hash);
    const left = settings === undefined ? "#/" : settingsHref(settings);
    places.delete(place.key);
    place.details.remove();
    void conversationCache.removeMachine(place.key);
    contents.prune((one) => one.machine !== place.key);
    if (shown) {
      history.replaceState(
        null,
        "",
        place.machine.gone ? left : at(place.machine.server, home, left),
      );
      void route();
    }
  };
  const listTrees = () => {
    everyEnvironment.list(everyPlace().map((place) => place.tree));
  };
  /** Lists `machine`'s environments as it told them and this browser keeps them. */
  const list = (machine: Held) => {
    const listed = listedHere(localStorage, machine.server, machine.name, machine.told);
    const before = machine.places;
    const entered: Place[] = [];
    machine.places = listed.map((one) => {
      let place = places.get(one.key);
      if (!place) {
        place = enter(machine, one);
        entered.push(place);
      }
      place.heading = one.name;
      place.name = one.title;
      place.tree.headed({
        name: one.name,
        ...(one.machine === undefined ? {} : { machine: one.machine }),
        seen: seenFrom(machine),
        environment: machine.told.length < 2 ? "only" : one.id === DEFAULT ? "default" : "other",
      });
      place.details.rename(one.title);
      const usable = place.problem === undefined;
      place.problem = one.problem;
      if (one.problem !== undefined) {
        if (usable) lost(place, one.problem);
      } else if (!usable && !entered.includes(place)) entered.push(place);
      return place;
    });
    listTrees();
    for (const place of entered) linkIn(place);
    for (const place of before) if (!machine.places.includes(place)) leave(place);
    showDetails();
    drawTrees();
    tellFollowers();
  };
  const tellEnvironments = (machine: Held, told: Environment[]) => {
    machine.told = told;
    keepTold(localStorage, machine.server, told);
    forgetGone(localStorage, machine.server, told);
    list(machine);
    askedOf(machine);
  };
  /** Opens the place the page's address names, if it waited on what `machine` holds. */
  const askedOf = (machine: Held) => {
    if (machine.asked) return;
    machine.asked = true;
    const key = hereKey();
    if (machineOf(key) === machine.server && key !== machine.server) void route(true);
  };
  /** Asks `machine` for a change to its environments; resolves with why not, if it refused. */
  const askEnvironments = async (
    machine: Held,
    request: EnvironmentsRequest,
  ): Promise<string | undefined> => {
    const link = machine.link;
    if (!link) return `${machine.name} is not linked`;
    try {
      const reply = await link.ask<EnvironmentsReply>("environments", request);
      if (reply.op === "refused") return reply.reason;
      if (reply.op === "environments" && machine.link === link)
        tellEnvironments(machine, reply.environments);
      return undefined;
    } catch (error) {
      return String(error);
    }
  };
  const changeEnvironment = (place: Place, change: EnvironmentChange) => {
    const { machine, id, heading } = place;
    const { server } = machine;
    switch (change) {
      case "add":
        addEnvironmentTo(server);
        break;
      case "rename":
        renameDialog(heading, (name) => {
          nameHere(localStorage, server, id, name);
          list(machine);
          void askEnvironments(machine, { op: "rename", id, name }).then((refused) => {
            if (refused !== undefined)
              status.failed(`Only the windows here call it ${name}`, refused);
          });
        });
        break;
      case "remove":
        askDialog(hideAsked(heading, machine.name), () => {
          hideEnvironment(localStorage, { server, id, name: heading, machine: machine.name });
          list(machine);
          showRemoved();
        });
        break;
      case "delete":
        askDialog(deleteAsked(heading, machine.name), () => {
          void askEnvironments(machine, { op: "delete", id }).then((refused) => {
            if (refused !== undefined) status.failed(`${heading} was not deleted`, refused);
          });
        });
        break;
    }
  };
  // Put away on the click rather than on the move: a link to what is
  // already shown moves nowhere, yet the user asked to see it.
  trees.addEventListener("click", (event) => {
    if (narrow.matches && event.target instanceof Element && event.target.closest("a"))
      frame.toggle("sidebar", false, false);
  });
  app.replaceChildren(frame.element);
  // The machine whose settings the center shows, so a view of another's is not reused.
  let settingsOf: string | undefined;
  let settingsShown: SettingsPlace | undefined;
  // `relinked` when a machine linked again rather than the user moving.
  const route = async (relinked = false) => {
    // Each move leaves what was shown before, and only the latest move
    // draws: one still opening when the user moves on is given up.
    const move = ++moves;
    const where = opening?.hash === location.hash ? opening.where : "tab";
    opening = undefined;
    shownSession = undefined;
    const isCurrent = () => move === moves;
    const { place: routedPlace, hash } = here();
    // An environment this browser has not seen yet is known once its machine tells it.
    const unlisted = routedPlace ? undefined : machines.get(machineOf(hereKey()));
    if (unlisted && !unlisted.asked) {
      contents.hide();
      frame.center.replaceChildren(
        element(
          "div",
          { className: "center-content note-page", role: "status" },
          `Linking to ${unlisted.name}…`,
        ),
      );
      return;
    }
    const place = routedPlace ?? current();
    const id = shownId();
    const terminal = shownTerminal();
    const edit = editPath(hash);
    showDetails();
    drawTrees();
    // A narrow screen opens on the tree, as a home; after that each move
    // shows what was moved to, which the tree would cover.
    if (narrow.matches && !relinked) {
      frame.toggle(
        "sidebar",
        move === 1 && id === undefined && terminal === undefined && edit === undefined,
        false,
      );
      frame.toggle("details", false, false);
    }
    try {
      const settings = settingsPlace(hash);
      if (settingsWindow && settings === undefined) {
        location.replace(on(place, "#/settings"));
        return;
      }
      const addressed: Resource | undefined =
        terminal !== undefined
          ? { kind: "terminal", machine: place.key, id: terminal }
          : id
            ? { kind: "session", machine: place.key, id }
            : edit !== undefined
              ? { kind: "edit", machine: place.key, path: edit }
              : contents
                  .resources()
                  .find((one) => one.kind === "page" && addressOf(one) === location.hash);
      if (addressed) {
        contents.open(addressed, where, !choosingAView());
      } else if (settings !== undefined) {
        contents.hide();
        if (!place.link && needsLink(settings)) {
          frame.center.replaceChildren(
            element(
              "div",
              { className: "center-content note-page", role: "status" },
              place.problem === undefined
                ? `Linking to ${place.name}…`
                : `${place.name} cannot be used: ${place.problem}`,
            ),
          );
          return;
        }
        // Linked again, the page shown keeps what it holds unsaved; only its list is read again.
        // About holds nothing, and tells the server it is linked to now.
        if (
          relinked &&
          settings !== "about" &&
          settingsOf === place.key &&
          settingsShown === settings &&
          frame.center.querySelector(".settings-page")
        ) {
          refreshSettings(frame);
          return;
        }
        settingsOf = place.key;
        settingsShown = settings;
        settingsScreen(frame, settings, {
          done: desktop && settingsWindow ? () => void getCurrentWindow().close() : undefined,
          machine: place.name,
          environment: place.machine.told.length > 1 ? place.id : undefined,
          servesThisWindow: !desktop && place.machine.home,
          atLogin:
            desktop && place.machine.home
              ? {
                  read: () => desktop<boolean>("server_starts_at_login"),
                  set: (on) => desktop<void>("server_set_starts_at_login", { on }),
                }
              : undefined,
          ask: (request) =>
            place.link
              ? askSettings(place.link.open("settings"), request)
              : Promise.resolve({ op: "refused", reason: `${place.name} is not linked` }),
          profileAsk: (request) =>
            place.link
              ? askProfiles(place.link.open("profiles"), request)
              : Promise.resolve({ op: "refused", reason: `${place.name} is not linked` }),
          profileKey: place.key,
          machines: machinesHere,
          ...(desktop
            ? {
                editors: listEditors,
                appVersion: getVersion,
                askApp: async (request: SettingsRequest): Promise<SettingsReply> => {
                  const own = places.get(home);
                  return own?.link
                    ? askSettings(own.link.open("settings"), request)
                    : { op: "refused", reason: "This computer is not linked" };
                },
              }
            : {}),
          restored() {
            joinListed();
            listAgain();
          },
          askServer: (request) =>
            place.link
              ? place.link.ask<ServerReply>("server", request)
              : Promise.resolve({ op: "refused", reason: `${place.name} is not linked` }),
          askPairing: (request) =>
            place.link
              ? place.link.ask<PairingReply>("pairing", request)
              : Promise.resolve({ op: "refused", reason: `${place.name} is not linked` }),
          openTerminal: (terminal) => {
            const shown = on(place, `#/terminal/${encodeURIComponent(terminal.id)}`);
            // The settings window shows only settings; the terminal is worked in beside the work.
            if (desktop && settingsWindow) showInWork(desktop, shown);
            else location.hash = shown;
          },
          at: (hash) => on(place, hash),
        });
      } else {
        const fresh = hash.startsWith("#/new");
        if (!fresh && contents.layout.tabs.length > 0) contents.show();
        else {
          const id = offered ? `${NEW}?offer=${crypto.randomUUID()}` : hash === "" ? NEW : hash;
          if (offered) {
            draftOffers.set(id, offered);
            offered = undefined;
          }
          contents.open({ kind: "draft", machine: place.key, id }, where);
        }
      }
    } catch (error) {
      if (isCurrent()) failed(frame, error);
    }
  };
  addEventListener("hashchange", () => void route());
  bindRowMenu(frame.sidebar, {
    run: (action) => runAction(action),
    scratch: (machine) => scratchDraft((machine && places.get(machine)) || current()),
    environment: (change, machine) =>
      changeEnvironment((machine && places.get(machine)) || current(), change),
    reveal: (machine) =>
      machine !== undefined && machineOf(machine) === home ? revealHere() : undefined,
  });
  // The version of the server that gave a browser this page: the first it linked to, as the page
  // stays what it is when the server is updated under it.
  let pageVersion: string | undefined;
  const reactions = followReactions({
    busy: () => standing(everySession()).working > 0,
    async tell(measured) {
      const version = desktop ? await getVersion() : pageVersion;
      if (version === undefined) return;
      const window = desktop ? "desktop" : "browser";
      await places.get(home)?.link?.ask("metrics", { op: "add", version, window, measured });
    },
  });
  runAction = bindKeys(frame, {
    runs: (action) => reactions.does(action),
    picker: () => pick(current()),
    layout(action) {
      if (settingsWindow) {
        if (action === "tab.close") void getCurrentWindow().close();
        return;
      }
      // Closing is for the tab in sight; the rest bring the tabs back into it.
      if (action === "tab.close" && !frame.center.querySelector(".content-layout")) return;
      if (action.startsWith("tab.")) {
        if (contents.layout.tabs.length === 0) return;
        contents.show();
      } else if (!frame.center.querySelector(".content-layout")) return;
      if (action === "tab.next" || action === "tab.prev")
        contents.cycle(action === "tab.next" ? 1 : -1);
      else if (action === "tab.close") contents.closeTab();
      else if (action === "tab.recent") contents.lastTab();
      else if (action === "tab.move_next" || action === "tab.move_prev")
        contents.moveTab(action === "tab.move_next" ? 1 : -1);
      else if (action === "pane.wider" || action === "pane.narrower")
        contents.resize("columns", action === "pane.wider" ? RESIZE_STEP : -RESIZE_STEP);
      else if (action === "pane.taller" || action === "pane.shorter")
        contents.resize("rows", action === "pane.taller" ? RESIZE_STEP : -RESIZE_STEP);
      else if (/^tab\.[1-9]$/.test(action)) contents.select(Number(action.slice(4)) - 1);
      else if (action === "pane.split_down" || action === "pane.split_right")
        contents.split(action === "pane.split_down" ? "rows" : "columns");
      else if (action === "pane.close") contents.closePane();
      else if (action === "pane.equalize") contents.equalize();
      else if (action.startsWith("pane.")) contents.rearrange(action.slice("pane.".length));
    },
    move: (action) => contents.navigate(action),
    enter: (action) => contents.enter(action),
    waiting(step) {
      // Every machine's, in the order the tree lists the machines.
      const waiting = everyPlace().flatMap((place) =>
        needing(place.sessions).map((session) => ({ place, session })),
      );
      if (waiting.length === 0) return;
      const shown = current();
      const at = waiting.findIndex(
        ({ place, session }) => place === shown && session.id === shownId(),
      );
      const next =
        at < 0
          ? step > 0
            ? 0
            : waiting.length - 1
          : (at + step + waiting.length) % waiting.length;
      const one = waiting[next];
      if (one) location.hash = on(one.place, `#/session/${encodeURIComponent(one.session.id)}`);
    },
    zoom: desktop ? zoomBy : undefined,
    scratch: (where) => scratchDraft(current(), where),
    draft(row, where) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const id = row === undefined ? shownId(place) : row.session;
      const terminal = row === undefined ? shownTerminal(place) : row.terminal;
      const session = place.sessions.find((one) => one.id === id);
      const opened = place.terminals.find((one) => one.id === terminal);
      const cwd = (session ?? opened)?.scratch
        ? undefined
        : (row?.cwd ??
          session?.worktree ??
          opened?.worktree ??
          opened?.cwd ??
          (row === undefined ? shownDraftFolder(place) : undefined));
      // In no folder, or the scratch folder's empty one, it is a scratch session.
      if (cwd) go(on(place, newSessionHref(cwd)), where);
      else scratchDraft(place, where);
    },
    restart: (what, machine) =>
      restartOn(((machine && places.get(machine)) || current()).machine, what),
    settings: () => {
      const place = current();
      if (settingsWindow) return;
      if (desktop) openSettingsWindow(desktop, on(place, "#/settings"), place.name);
      else location.hash = on(place, "#/settings");
    },
    about: () => {
      const place = current();
      const shown = on(place, "#/settings/about");
      if (desktop && !settingsWindow) openSettingsWindow(desktop, shown, place.name);
      else location.hash = shown;
    },
    rename(id, machine) {
      const place = (machine && places.get(machine)) || current();
      const target = id ?? shownId(place);
      if (target === undefined) return;
      if (target !== shownId(place)) {
        pendingRename = target;
        location.hash = on(place, `#/session/${encodeURIComponent(target)}`);
      } else if (shownSession !== undefined) {
        // The name is written in the content, which the tree covers.
        if (narrow.matches) frame.toggle("sidebar", false, false);
        shownSession.rename();
      } else pendingRename = target;
    },
    terminal(command, row, where) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const session = row === undefined ? shownId(place) : row.session;
      const terminal = row === undefined ? shownTerminal(place) : row.terminal;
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
          : (place.sessions.find((one) => one.id === session)?.cwd ??
            place.terminals.find((one) => one.id === terminal)?.cwd ??
            (row === undefined ? shownDraftFolder(place) : undefined) ??
            null);
      const from =
        row === undefined
          ? (place.sessions.find((one) => one.id === session)?.code ??
            place.terminals.find((one) => one.id === terminal)?.session)
          : row.conversation;
      openTerminal(place, cwd, command, undefined, from, where).catch((error: unknown) =>
        status.failed("The terminal could not be opened", error),
      );
    },
    stop(row, area) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const program = programAt(place, row);
      if (program) return void endProgram(program, area);
      const id = row === undefined ? shownId(place) : row.session;
      const session = place.sessions.find((one) => one.id === id);
      if (!session) return;
      switch (stageOf(session)) {
        case "running":
          return sleepOn(place, session, area);
        case "resting":
          return shut(place, session.id);
        case "closed":
          return deleteOn(place, session);
      }
    },
    moveSession(row) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const id = row === undefined ? shownId(place) : row.session;
      const session = place.sessions.find((one) => one.id === id);
      if (session && stageOf(session) !== "closed")
        moveTo(place, session).catch((error: unknown) =>
          status.failed("The session was not moved", error),
        );
    },
    close(row) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const id = row === undefined ? shownId(place) : row.session;
      const session = place.sessions.find((one) => one.id === id);
      if (session && stageOf(session) !== "closed") shut(place, session.id);
    },
    forget(row) {
      const place = (row?.machine && places.get(row.machine)) || current();
      const id = row === undefined ? shownId(place) : row.session;
      const session = place.sessions.find((one) => one.id === id);
      if (session && stageOf(session) === "closed") deleteOn(place, session);
    },
  });
  if (desktop) keysChanged = followMenu(desktop, runAction);
  const linkedMachine = (machine: Held, made: Link) => {
    // Removed while it was linking.
    if (machine.gone) {
      made.close();
      return;
    }
    machine.link = made;
    machine.unlinked = undefined;
    tellFollowers();
    machine.restarting = false;
    drawRestarting();
    machine.pairingNotices?.close();
    machine.pairingNotices = pairingNotices(
      machine.name,
      (request) => made.ask<PairingReply>("pairing", request),
      () => document.visibilityState === "visible" && document.hasFocus(),
    );
    frame.element.insertBefore(machine.pairingNotices.element, frame.element.children[1] ?? null);
    machine.serverNotice?.close();
    machine.serverNotice = undefined;
    void made.ask<ServerReply>("server", { op: "about" }).then(
      (about) => {
        if (about.op !== "about" || machine.link !== made) return;
        if (machine.home) pageVersion ??= about.version;
        const told = serverBehind(__ADROIT_BUILT__ ?? undefined, about, machine.name);
        if (told === undefined) return;
        machine.serverNotice = serverNotice(told, () => restartOn(machine, "server"));
        frame.element.insertBefore(machine.serverNotice.element, frame.element.children[1] ?? null);
      },
      () => {},
    );
    if (machine.home) banner.remove();
    for (const place of machine.places) linkIn(place);
    machine.watch?.close();
    machine.watch = watchEnvironments(
      made.open("environments"),
      (told) => {
        if (machine.link === made) tellEnvironments(machine, told);
      },
      // A server from before there were environments holds the default one alone.
      () => {
        if (machine.link === made) askedOf(machine);
      },
    );
  };
  /** Links `place` over its machine's link, where there is one and the place can be used. */
  const linkIn = (place: Place) => {
    const made = place.machine.link;
    if (made && place.problem === undefined)
      linked(place, place.id === DEFAULT ? made : made.within(place.id));
  };
  const linked = (place: Place, made: Link) => {
    place.link = made;
    place.tree.linked();
    place.relayNotices?.close();
    place.relayNotices = relayReview((request) => relayReply(made.open("relays"), request));
    frame.element.insertBefore(place.relayNotices.element, frame.element.children[1] ?? null);
    void made.ask<SessionsReply>("sessions", { op: "agents" }).then(rememberAgentLabels, () => {});
    place.watch?.close();
    const issues: { sessions?: string; terminals?: string } = {};
    const issue = (list: keyof typeof issues) => (reason?: string) => {
      issues[list] = reason;
      place.tree.error(issues.sessions ?? issues.terminals);
    };
    place.watch = keepSessions(
      () => made.open("sessions"),
      (listed, folders) => {
        place.folders = folders;
        place.listed = true;
        // Positions are let go only once every machine has said what it keeps,
        // so one listing first does not drop another's.
        if ([...places.values()].every((one) => one.listed || one.problem !== undefined))
          readings.retain([
            ...[...places.values()]
              .filter((other) => other !== place)
              .flatMap((other) => other.sessions.map((session) => session.id)),
            ...listed.map((session) => session.id),
          ]);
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
        const others = new Map(
          [...places.values()]
            .filter((other) => other !== place)
            .map((other) => [other.key, other.sessions.map((session) => session.id)]),
        );
        for (const move of sessionMoves.listed(
          place.key,
          place.sessions.map((session) => session.id),
          listed.map((session) => session.id),
          others,
        ))
          followMove(move);
        place.sessions = markDelegating(listed.map((session) => readings.apply(session)));
        for (const look of place.sessionLinks) look();
        const shown: { machine: string; id: string }[] = [];
        contents.each((resource) => {
          if (resource.kind === "session")
            shown.push({ machine: resource.machine, id: resource.id });
        });
        const lists = new Map(
          [...places.values()]
            .filter((one) => one.listed)
            .map((one) => [one.key, one.sessions.map((session) => session.id)]),
        );
        for (const move of movedAway(shown, lists)) followMove(move);
        picker?.update();
        sendInitial(place, place.sessions);
        drawTrees();
        contents.each((resource, view, paneId) => {
          if (resource.kind !== "session" || resource.machine !== place.key) return;
          const session = place.sessions.find((one) => one.id === resource.id);
          if (session) view.session?.update(session);
          if (
            (view.waiting && session?.state !== "starting") ||
            (session && view.outdated?.(session))
          )
            contents.retry(paneId);
        });
        contents.refresh();
        markShownRead();
      },
      issue("sessions"),
      viewer,
    );
    place.terminalWatch?.close();
    // A list asked for from here on holds what started before it.
    place.startedTerminals.clear();
    place.tree.error();
    place.terminalWatch = keepTerminals(
      () => made.open("terminals"),
      (listed) => {
        const ran = place.terminals.flatMap((one) => (one.running ? [one.id] : []));
        if (terminalsOver(ran, listed, place.startedTerminals).length > 0)
          for (const told of place.maybeSignedIn) told();
        place.terminals = listed;
        for (const { id } of listed) place.startedTerminals.delete(id);
        const shown = contents
          .resources()
          .flatMap((one) => (one.kind === "terminal" && one.machine === place.key ? [one.id] : []));
        const awaited = [...place.terminalEnds.keys()].filter((id) => !shown.includes(id));
        for (const id of terminalsOver([...shown, ...awaited], listed, place.startedTerminals))
          terminalOver(place.key, id);
        drawTrees();
        contents.each((resource, view) => {
          if (resource.kind !== "terminal" || resource.machine !== place.key) return;
          const current = place.terminals.find((one) => one.id === resource.id);
          if (current) view.terminal?.update(current);
        });
        contents.refresh();
        picker?.update();
      },
      issue("terminals"),
    );
    place.work?.close();
    place.details.update([]);
    place.details.linked((request) => made.ask<ServerReply>("server", request));
    place.work = watchWork(made.open("work"));
    place.work.look({ subjects: [{ kind: "machine" }], client: "web", ...place.sight });
    place.files = new Map();
    place.work.watch((work) => {
      place.details.update(addedAbout(work, { kind: "machine" }));
      place.files = work.folders;
      place.worktrees = work.worktrees ?? new Map();
      tellPlaces(place);
    });
    void scratchDirectory(made, false).then(
      (scratch) => {
        if (place.link !== made) return;
        place.scratch = scratch;
        tellPlaces(place);
      },
      (error: unknown) => console.debug("Scratch is listed once it is used", error),
    );
    if (desktop && place.key === home) {
      void listEditors().catch((error: unknown) =>
        console.debug("Files open in Adroit's own editor", error),
      );
      if (carrying)
        void watchCopies(made).catch((error: unknown) =>
          console.debug("The copies edited here are watched no more", error),
        );
    }
    carrying?.again();
    contents.remount(place.key);
    if (current() === place) void route(true);
  };
  const lostMachine = (machine: Held, reason: string) => {
    machine.link = undefined;
    machine.unlinked = reason;
    tellFollowers();
    machine.watch?.close();
    machine.watch = undefined;
    machine.serverNotice?.close();
    machine.serverNotice = undefined;
    machine.pairingNotices?.close();
    machine.pairingNotices = undefined;
    for (const place of machine.places) lost(place, place.problem ?? reason);
    if (machine.home) {
      banner.textContent = `Linking again… (${reason})`;
      document.body.prepend(banner);
    }
  };
  const lost = (place: Place, reason: string) => {
    place.relayNotices?.close();
    place.relayNotices = undefined;
    if (current() === place) picker?.close();
    place.link = undefined;
    place.tree.linked(reason);
    place.watch?.close();
    place.watch = undefined;
    place.terminalWatch?.close();
    place.terminalWatch = undefined;
    place.work?.close();
    place.work = undefined;
    place.details.update([]);
    place.details.linked(undefined);
  };
  join({ server: device.server, address: homeUrl, name: homeName, home: true });
  for (const machine of loadMachines(localStorage))
    if (machine.server !== device.server) join(machine);
  void route();
}

/** Says the page is not linked, above whatever it shows meanwhile. */
const banner = element("p", { className: "banner", role: "status" });

/** The server of the desktop app's machine, once one has run there. */
/** A prompt written in the desktop app's Neovim, or none when it cannot be opened. */
async function promptInNeovim(shell: Invoke): Promise<NeovimPrompt | undefined> {
  neovim ??= neovimLink({
    invoke: (command, args) => shell(command, args),
    subscribe: (handler) =>
      getCurrentWebviewWindow().listen<NeovimNotice>(NEOVIM_EVENT, (event) =>
        handler(event.payload),
      ),
  });
  try {
    return await neovimPrompt(await neovim, { background: themeKind() });
  } catch (error) {
    console.debug("Prompts are written in the conversation's own input", error);
    return undefined;
  }
}

async function desktopHome(shell: Invoke): Promise<string> {
  // Drawn once, so a start under way is not drawn over as the page retries.
  const said = element("span", {});
  const failed = element("span", { className: "banner-failed" });
  const start = element(
    "button",
    { type: "button", className: "banner-action" },
    "Start the server",
  );
  start.addEventListener("click", () => {
    start.disabled = true;
    start.textContent = "Starting…";
    shell("server_start").then(
      () => {
        start.textContent = "Started";
        failed.textContent = "";
      },
      (error) => {
        start.disabled = false;
        start.textContent = "Start the server";
        failed.textContent = `It did not start: ${String(error)}`;
      },
    );
  });
  const banner = element("p", { className: "banner" }, said, " ", start, " ", failed);
  for (;;) {
    try {
      return await shell<string>("home_server");
    } catch (error) {
      said.textContent = `Waiting for this machine's server: ${String(error)}`;
      if (banner.parentElement !== app) app.replaceChildren(banner);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

type Adding = Omit<MachineAdding, "added">;

/** Adding a machine by the page's own key, over the WebSocket beside that machine's page. */
function addingByPage(secret: Uint8Array): Adding {
  return {
    asks: {
      example: "https://machine.tailnet.ts.net",
      hint: "Of the machine's page, which it serves over HTTPS.",
      wrong: "Give the HTTPS address of the machine's page.",
    },
    read(typed) {
      const address = linkAddress(typed);
      return address === undefined ? undefined : { address, name: new URL(address).hostname };
    },
    pair: (address, code, queued) =>
      pair(address, secret, deviceCalled(navigator.userAgent), code, queued),
  };
}

/** Adding a machine by the key the desktop app's shell keeps. */
function addingByShell(shell: Invoke): Adding {
  return {
    asks: {
      example: "studio.local",
      hint: "The machine's host name or IP address, on your network or Tailscale.",
      wrong: "Give the machine's host name or IP address.",
    },
    read(typed) {
      const address = deviceAddress(typed);
      return address === undefined ? undefined : { address, name: deviceName(address) };
    },
    pair: (address, code, queued) =>
      shell<string>("pair_machine", { address, code, queued: new Channel<null>(queued) }),
  };
}

/**
 * Pairs a new key with the machine: with `given`, the code the machine put in
 * the page's address, or else with one shown here for the user to type on it.
 */
async function pairDevice(given: string | undefined): Promise<Device> {
  const secret = generateSecret();
  const name = deviceCalled(navigator.userAgent);
  const code = given ?? generateCode();
  const server = await pairWhenAccepted(
    (queued) => pair(homeUrl, secret, name, code, queued),
    (state) => app.replaceChildren(pairScreen(given === undefined ? code : undefined, state)),
  );
  const device = { secret, server };
  saveDevice(localStorage, device);
  return device;
}

async function showDraft(
  frame: Shell,
  place: Place,
  link: Link,
  alive: () => boolean,
  hash: string,
  focused: () => boolean,
  offer: DraftOffer | undefined,
  sendInitial: (place: Place, listed: Session[]) => void,
  became: (place: Place, session: Session) => void,
  signInOn: SignInOn,
  bringForward: (place: Place, session: string) => void,
  machines: Omit<DraftMachines, "key" | "read">,
): Promise<import("./draft.ts").DraftScreen | undefined> {
  const readMachine = (there: Place, linked: Link) =>
    draftMachine(there, linked, alive, focused, sendInitial, became, signInOn);
  const opened = await readMachine(place, link);
  if (!alive() || place.link !== link) return;
  let shown = place;
  let links: (() => void) | undefined;
  return draftScreen(frame, {
    ...opened,
    focus: focused(),
    machines: {
      ...machines,
      key: place.key,
      read: async (key) => {
        const there = places.get(key);
        if (!there?.link) throw new Error(`${there?.name ?? "The machine"} is not linked`);
        const linked = there.link;
        const read = await readMachine(there, linked);
        if (places.get(key) !== there || there.link !== linked)
          throw new Error(`${there.name} is no longer linked`);
        return read;
      },
      moved(key, folder) {
        const there = places.get(key);
        if (there && links) {
          shown.sessionLinks.delete(links);
          there.sessionLinks.add(links);
          shown = there;
          links();
        }
        machines.moved(key, folder);
      },
    },
    cwd: offer?.cwd ?? draftPlace(hash) ?? "",
    worktree: offer?.worktree ?? "",
    from: offer?.from,
    prompt: offer?.prompt,
    images: offer?.images,
    prepare: (chat) => {
      offerImagePicker(chat, desktop ? shellHost(desktop) : undefined);
      const theme = chatTheme();
      if (theme !== undefined) chat.theme = theme;
      const look = offerSessionLinks(
        chat,
        () => shown.sessions,
        () => undefined,
        (session) => bringForward(shown, session.id),
      );
      links = look;
      shown.sessionLinks.add(look);
      let open = true;
      const written = desktop ? promptInNeovim(desktop) : Promise.resolve(undefined);
      void written.then((input) => {
        if (input && open) chat.promptInput = input;
        else void input?.close();
      });
      return () => {
        open = false;
        shown.sessionLinks.delete(look);
        void written.then((input) =>
          input?.close().catch((error) => console.debug("Neovim had closed already", error)),
        );
      };
    },
  });
}

/** What a draft asks of `place` over `link`, with the agents it runs. */
async function draftMachine(
  place: Place,
  link: Link,
  alive: () => boolean,
  focused: () => boolean,
  sendInitial: (place: Place, listed: Session[]) => void,
  became: (place: Place, session: Session) => void,
  signInOn: SignInOn,
): Promise<DraftMachine> {
  const agents = await link.ask<SessionsReply>("sessions", { op: "agents" });
  return {
    machine: place.name,
    server: place.machine.server,
    agents: startAgents(agents),
    agent: defaultAgent(agents),
    signIn: (agent) => signInOn(place, link, agent),
    completions: (starts) => [
      draftPaths(machineHost(link), starts),
      sessionProvider(
        () => place.sessions,
        () => undefined,
      ),
    ],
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
      if (!resume) knownOptions.put(place.drafts, agent, cwd, reply.options);
      return { cwd: reply.cwd, options: reply.options };
    },
    knownOptions: (agent, cwd) => knownOptions.get(place.drafts, agent, cwd),
    choose: (from) => chooseDirectory(place, link, from),
    folders: {
      places: async () => {
        const [scratch, listed] = await Promise.all([
          scratchDirectory(link, false).catch(() => null),
          link.ask<FileReply>("file", { op: "list", hidden: false }),
        ]);
        return {
          recent: recentFolders([...place.sessions, ...workedSessions(place.folders)], scratch),
          home: listed.op === "listed" ? listed.path : null,
        };
      },
      complete: async (typed, home) => {
        const at = completing(typed, home);
        if (at === null) return [];
        const listed = await link.ask<FileReply>("file", {
          op: "list",
          path: at.folder,
          hidden: at.prefix.startsWith("."),
        });
        return listed.op === "listed" ? completions(listed.path, listed.entries, at.prefix) : [];
      },
    },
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
      if (started.op === "sign_in_required") return { signIn: started.reason };
      if (started.op !== "started") return "The machine answered something else";
      firstPrompts.add(started.session.id, prompt);
      sendInitial(place, [
        ...place.sessions.filter((one) => one.id !== started.session.id),
        place.sessions.find((one) => one.id === started.session.id) ?? started.session,
      ]);
      if (!alive() || place.link !== link) return undefined;
      const wasFocused = focused();
      became(place, started.session);
      if (wasFocused)
        location.hash = on(place, `#/session/${encodeURIComponent(started.session.id)}`);
      return undefined;
    },
  };
}

/** Shows what is on this machine in its file manager; only the app sees its folders. */
function revealHere(): Reveal | undefined {
  if (!desktop) return undefined;
  const shell = desktop;
  return {
    label: (directory) => revealLabel(navigator.userAgent, directory),
    show: (path) =>
      void shell("reveal", { path }).catch((error) =>
        status.failed(`${path} could not be shown`, error),
      ),
  };
}

// One for the whole window: what is copied on a machine is pasted on any.
const fileClipboard = new FileClipboard(
  // No clipboard is there for a page not served securely.
  async (text) => {
    if (!navigator.clipboard) throw new Error("this page may not write to it");
    await navigator.clipboard.writeText(text);
  },
  desktop && desktopFiles(desktop),
);

function desktopFiles(shell: NonNullable<typeof desktop>): SystemFiles {
  return {
    machine: () => home,
    write: (paths) => shell("clipboard_write_files", { paths }),
    read: () => shell("clipboard_read_files"),
  };
}

/** Puts what `clip` holds into `folder` on the machine of `place`, from whichever it is on. */
function transferTo(
  place: Place,
  link: Link,
  clip: Clip,
  folder: string,
  progress: (bytes: number) => void,
): Promise<FileReply> {
  const { server, name } = place.machine;
  if (clip.machine === server)
    return link.ask("file", { op: "transfer", paths: clip.paths, folder, moving: clip.moving });
  const from = machines.get(clip.machine);
  const linked = from?.places.find((one) => one.link)?.link;
  if (!from || !linked)
    return Promise.reject(new Error(`${from?.name ?? "Its machine"} is not linked`));
  return carryFiles(
    { name: from.name, open: (stream) => linked.open(stream) },
    { name, open: (stream) => link.open(stream) },
    clip,
    folder,
    progress,
  );
}

/** Asks for a folder on `place`; null when the user cancels. */
function chooseDirectory(
  place: Place,
  link: Link,
  from: string,
  title = "The folder to start in",
): Promise<string | null> {
  return chooseFolder(
    {
      sessions: [...place.sessions, ...workedSessions(place.folders)],
      places: () => machinePlaces(link),
      list: (path, hidden) =>
        link.ask<FileReply>(
          "file",
          path === null ? { op: "list", hidden } : { op: "list", path, hidden },
        ),
    },
    from,
    title,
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
  place: Place,
  link: Link,
  id: string,
  current: () => boolean,
  shown: () => void,
  focused: () => boolean,
  showFileFrom: (path: string, session: string, where: OpenWhere) => void,
  bringForward: (session: string) => void,
  retarget: (session: Session) => void,
  become: (session: Session) => void,
  reviewRelay: (id: string) => void,
  sleep: (session: Session) => void,
  forget: (session: Session) => void,
  signInOn: SignInOn,
  startIn: { session(folder: string): void; terminal(folder: string): void },
  served: {
    /** Opens what the session's machine serves in a tab. */
    tab(url: string, session: string): void;
    /** Opens it in the system's browser, where that reaches it. */
    browser?(url: string): void;
  },
  signal: AbortSignal,
  savedPreview?: Preview,
): Promise<ContentView | undefined> {
  const waiting = conversationOpening(frame.center);
  signal.addEventListener("abort", waiting.close, { once: true });
  const firstPrompt = firstPrompts.prompt(id);
  if (firstPrompt) {
    savedPreview?.close();
    savedPreview = firstPromptPreview(firstPrompt, chatTheme());
    savedPreview.mount(frame.center);
    signal.addEventListener("abort", savedPreview.close, { once: true });
  }
  // The watch may not have told the sessions yet when the page opens on one.
  let asked: readonly Session[] = [];
  let session = place.sessions.find((one) => one.id === id);
  if (session === undefined) {
    const listed = await link.ask<SessionsReply>("sessions", { op: "list" }).catch((error) => {
      waiting.close();
      signal.removeEventListener("abort", waiting.close);
      throw error;
    });
    if (!current()) {
      waiting.close();
      signal.removeEventListener("abort", waiting.close);
      return;
    }
    asked = listed.op === "sessions" ? listed.sessions : [];
    session = asked.find((one) => one.id === id);
  }
  session = place.sessions.find((one) => one.id === id) ?? session;
  if (session === undefined) {
    waiting.close();
    signal.removeEventListener("abort", waiting.close);
    savedPreview?.failed();
    if (!savedPreview?.available) failed(frame, `No session ${id} on ${place.name}`);
    return { close: () => savedPreview?.close() };
  }
  if (session.state === "starting") {
    waiting.close();
    signal.removeEventListener("abort", waiting.close);
    const prompted = firstPrompt && savedPreview;
    if (prompted) return { waiting: true, close: () => prompted.close() };
    const starting = conversationOpening(frame.center, "Starting your agent");
    signal.addEventListener("abort", starting.close, { once: true });
    return { waiting: true, close: () => starting.close() };
  }
  const historyId = id;
  const peer = namedPeer(() => (place.sessions.length > 0 ? place.sessions : asked));
  const opening = await openCachedConversation({
    parent: frame.center,
    signal,
    preview: savedPreview,
    cache: conversationCache,
    machine: place.key,
    session: historyId,
    current,
    retry: () => location.reload(),
    open: () =>
      resumeConversation(
        () => conversationCache.get(place.key, historyId),
        (resume) =>
          sessionChat(
            link.open(`session/${historyId}`),
            linkBlobs(() => link.open("blob"), historyId),
            {
              history: (read) => conversationCache.remember(place.key, historyId, read),
              resume,
              peer,
            },
          ),
      ),
  }).finally(() => {
    waiting.close();
    signal.removeEventListener("abort", waiting.close);
  });
  if (!opening) return;
  if ("offline" in opening) return { close: () => opening.offline.close() };
  let connection = opening.connection;
  const preview = opening.preview;
  if (!current()) {
    connection.close();
    preview?.close();
    return;
  }
  // The sessions watch may have told more of it while the chat connected.
  session = place.sessions.find((one) => one.id === id) ?? session;
  const chat = document.createElement("adroit-chat");
  chat.openPeer = openPeer(
    () => place.sessions,
    bringForward,
    ({ code }) =>
      showOn(place)(
        "Could not open the session",
        element("p", {}, `#${code} is no longer on this machine.`),
      ),
  );
  const watched = new ConversationWatch();
  const renameSession = async (title: string) => {
    const reply = await link.ask<SessionsReply>("sessions", { op: "rename", id, title });
    if (reply.op === "refused") throw new Error(reply.reason);
  };
  const send = unsettled.keep(
    place.drafts,
    id,
    namePrompts(connection.prompt, renameSession, (error) => {
      if (current())
        showOn(place)("Could not save the session name", element("p", {}, String(error)));
    }),
    connection.position,
  );
  // An agent may take long to say it took its first prompt in: until then the
  // prompt is shown as one sent here.
  const first = connection.readOnly ? undefined : firstPrompts.show(id);
  if (first) {
    signal.addEventListener("abort", first.release, { once: true });
    showFirst(chat, first);
  }
  const signIn = signInOn(
    place,
    link,
    () => session?.agent ?? "",
    () => session?.profile_revision,
  );
  const signInCard = answerSignIn(chat, signIn);
  signal.addEventListener("abort", signInCard.close, { once: true });
  watched.follow(chat);
  chat.connection = {
    ...connection,
    auth: signIn.auth,
    prompt: first ? joinFirst(first, send) : send,
  };
  // The log may end with a turn that failed for want of a sign-in made since.
  void connection
    .replayed()
    .then(signInCard.check)
    .catch((error) => console.debug("The session ended before its log was told", error));
  const host = machineHost(link);
  chat.completionProviders = [
    ...chat.completionProviders,
    sessionProvider(
      () => place.sessions,
      () => id,
    ),
  ];
  const links = offerSessionLinks(
    chat,
    () => place.sessions,
    () => id,
    (one) => bringForward(one.id),
  );
  place.sessionLinks.add(links);
  signal.addEventListener("abort", () => place.sessionLinks.delete(links), { once: true });
  offerSessionPaths(chat, host, session.cwd);
  // What a link leads to is asked for without the press that asked.
  let pressedOutside = false;
  for (const press of ["click", "auxclick"] as const)
    chat.addEventListener(
      press,
      (event) => {
        pressedOutside = asksOutside(event);
      },
      { capture: true, signal },
    );
  const openServed = (url: string, outside: boolean) =>
    outside && served.browser ? served.browser(url) : served.tab(url, id);
  openLocalLinks(frame.details, openServed);
  void offerWindowRequests(chat, {
    shell: desktop ? shellHost(desktop) : undefined,
    onThisMachine: place.machine.home,
    showFile: (path) => showFileFrom(path, id, "tab"),
    openLocal(url) {
      if (!isLocal(url)) return false;
      openServed(url, pressedOutside);
      return true;
    },
    openTab: (url) => window.open(url, "_blank", "noopener"),
    share:
      typeof navigator.share === "function" ? (files) => navigator.share({ files }) : undefined,
    failed: (what, error) => showOn(place)(what, element("p", {}, String(error))),
  }).catch((error) =>
    console.debug("The desktop app said nothing of what it does with images", error),
  );
  const theme = chatTheme();
  if (theme !== undefined) chat.theme = theme;
  let images = offerChatImages(chat, link, session.cwd);
  const draft = bindPromptDraft(chat, promptDrafts, place.drafts, id);
  const prompt = desktop ? await promptInNeovim(desktop) : undefined;
  if (prompt) chat.promptInput = prompt;
  void unsettled.restore(place.drafts, id, showsAgain(chat, connection), chat, promptDrafts);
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
        {
          history: (read) => conversationCache.remember(place.key, next.id, read),
          peer,
        },
      );
      if (!current()) {
        replacement.close();
        return;
      }
      connection.close();
      connection = replacement;
      id = next.id;
      session = next;
      offerSessionPaths(chat, host, next.cwd);
      images?.close();
      images = offerChatImages(chat, link, next.cwd);
      chat.connection = {
        ...connection,
        auth: signIn.auth,
        prompt: unsettled.keep(
          place.drafts,
          next.id,
          namePrompts(connection.prompt, renameSession, (error) => {
            if (current())
              showOn(place)("Could not save the session name", element("p", {}, String(error)));
          }),
          connection.position,
        ),
      };
      draft.retarget(next.id, true);
      void unsettled.restore(
        place.drafts,
        next.id,
        showsAgain(chat, connection),
        chat,
        promptDrafts,
      );
      place.sessions = [next, ...place.sessions.filter((one) => one.id !== next.id)];
      native.update(next, connection.nativeTui);
      screen?.update(next);
      retarget(next);
      await chat.updateComplete;
      if (current() && focused()) chat.focusInput();
    },
  );
  const reveal = place.machine.home ? revealHere() : undefined;
  screen = sessionScreen(frame, place.name, {
    session,
    messages: {
      messages: (after) => readCorrespondence(link.open("correspondence"), id, after),
      proposals: async (after) => {
        const reply = await relayReply(link.open("relays"), { op: "list", session: id, after });
        if (reply.op !== "proposals")
          throw new Error("The machine did not return the relay history.");
        return reply;
      },
      decide: async (proposal, to) => {
        const reply = await relayReply(
          link.open("relays"),
          to === null
            ? { op: "decline", id: proposal }
            : { op: "approve", id: proposal, to: [...to] },
        );
        if (reply.op !== "proposal")
          throw new Error("The machine did not confirm the review decision.");
      },
      review: reviewRelay,
      policy: (action) => requestPolicy(link.open("requests"), { ...action, session: id }),
      imported: (after) => readImportedHistory(link.open("correspondence"), id, after),
    },
    peer: (code) => {
      const found = place.sessions.find((one) => one.code === code);
      return found && { name: sessionName(found), go: () => bringForward(found.id) };
    },
    family: {
      sessions: () => place.sessions,
      go: (one) => bringForward(one),
      setParent: async (parent) => {
        await requestPolicy(link.open("requests"), { op: "parent", parent, session: id });
      },
    },
    timeline: () => readTimeline(link.open("timeline"), id),
    chat,
    conversation: (seen) => watched.subscribe(seen),
    processes: {
      list: async () => {
        const reply = await link.ask<SessionsReply>("sessions", { op: "processes", id });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "processes") throw new Error("The machine did not list the processes.");
        return reply.processes;
      },
      stop: async (one, how) => {
        const reply = await link.ask<SessionsReply>("sessions", {
          op: "stop_process",
          id,
          pid: one.pid,
          started: one.started,
          force: how?.force ?? false,
          with_children: how?.withChildren ?? false,
        });
        if (reply.op === "refused") throw new Error(reply.reason);
      },
      details: async (one) => {
        const reply = await link.ask<SessionsReply>("sessions", {
          op: "process_details",
          id,
          pid: one.pid,
          started: one.started,
        });
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "process_details")
          throw new Error("The machine did not tell of the process.");
        return reply;
      },
      address: (port) => `http://localhost:${port}`,
      ...(served.browser ? { browse: served.browser } : {}),
    },
    native,
    work: () => watchWork(link.open("work")),
    find: () => link.ask<FileReply>("file", { op: "find", path: cwd }),
    createEntry: (folder, name, directory) =>
      link.ask<FileReply>("file", { op: "create", folder, name, directory }),
    operateEntries: {
      machine: place.machine.server,
      called: (machine) => machines.get(machine)?.name ?? "its machine",
      transfer: (clip, folder, progress) => transferTo(place, link, clip, folder, progress),
      trash: (paths) => link.ask<FileReply>("file", { op: "trash", paths }),
      clipboard: fileClipboard,
    },
    showFile: (path, where) => showFileFrom(path, id, where),
    bringForward: () => bringForward(id),
    startIn,
    ...(reveal ? { reveal } : {}),
    startWith: (prompt, images) =>
      startOffered(place, { cwd: session?.cwd ?? cwd, worktree: "", prompt, images }),
    ...(cwd ? { images: (arrived) => folderImages((name) => link.open(name), cwd, arrived) } : {}),
    openFile: (path, closed) =>
      fileView(
        (name) => link.open(name),
        path,
        closed,
        cwd && path.startsWith(`${cwd.replace(/\/$/, "")}/`) ? cwd : undefined,
      ),
    run: (subject, extension, id, argument) =>
      runCommand(link.open("command"), extension, id, subject, argument),
    show: showOn(place),
    rename: renameSession,
    shown,
    sleep: () => {
      if (session) sleep(session);
    },
    shut: async () => {
      const reply = await link.ask<SessionsReply>("sessions", { op: "stop", id });
      if (reply.op === "refused") throw new Error(reply.reason);
    },
    forget: () => {
      if (session) forget(session);
    },
    signIn: async () => (await signIn.open()).signedIn,
    resume: async (values) => {
      const reply = await link.ask<SessionsReply>("sessions", {
        op: "resume",
        id,
        ...(values.length ? { config_options: values } : {}),
      });
      if (reply.op === "sign_in_required") throw new SignInRequired(reply.reason);
      if (reply.op === "refused") throw new Error(reply.reason);
      if (reply.op === "started" && current()) become(reply.session);
    },
  });
  preview?.mount(frame.center);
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
      preview?.close();
      first?.release();
      signInCard.close();
      native.close();
      draft.close();
      void prompt?.close().catch((error) => console.debug("Neovim had closed already", error));
      connection.close();
      images?.close();
      screen?.close();
    },
    focus() {
      if (native.active()) native.focus();
      else if (connection.readOnly) chat.focusTranscript();
      else chat.focusInput();
    },
    active(on, described = on) {
      native.resize(on);
      screen?.active?.(described);
    },
    displayed: async (through) => {
      await connection.displayed(through);
      await chat.updateComplete;
    },
    outdated: (now) => now.cwd !== cwd,
    images: {
      attached: () => chat.attachments,
      // The chat takes images only once its agent told that it does.
      attach: async (files) => {
        await connection.replayed();
        await chat.attach(files);
      },
    },
  };
  await chat.updateComplete;
  if (preview) {
    try {
      if (!(await replayWhileOpen(connection, signal))) {
        view.close();
        return;
      }
      await chat.updateComplete;
      preview.close();
    } catch {
      connection.close();
      preview.failed();
      return view;
    }
  }
  if (!current()) {
    view.close();
    return;
  }
  if (pendingRename === id && focused()) {
    pendingRename = undefined;
    screen.rename();
  } else if (focused()) {
    if (connection.readOnly) chat.focusTranscript();
    else chat.focusInput();
  }
  return view;
}

/**
 * Draws `chat`'s Markdown with the images this browser allows, those on the
 * machine read through a ticket for the session's folder `cwd`.
 */
function offerChatImages(
  chat: AdroitChat,
  link: Link,
  cwd: string | null | undefined,
): FolderImages | undefined {
  chat.markdown = markdownPolicy(keptMarkdownImages());
  if (!cwd) {
    chat.files = null;
    return undefined;
  }
  const images = folderImages(
    (name) => link.open(name),
    cwd,
    (files) => {
      chat.files = files;
    },
  );
  chat.files = images.files;
  return images;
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
