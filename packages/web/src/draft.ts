// A new session before it starts, as Adroit drafts one: where it starts and
// with which agent in a card, and its first prompt written below in the
// Chat's own composer, which picks its settings as a session's does; sending
// the prompt starts it.

import type { CompletionProvider, ContentBlock, SessionConfigOption } from "@adroit-app/chat-core";
import type { AdroitChat } from "@adroit-app/chat-ui";
import { startupOptions } from "@adroit/chat";
import type { DraftStart } from "./chat-host.ts";
import { element } from "./dom.ts";
import { draftConnection, type StartRefused } from "./draft-connection.ts";
import { icon } from "./icons.ts";
import { reasonOf } from "./reason.ts";
import { SEND_KEY, type Shell } from "./shell.ts";
import type { SignIn } from "./sign-in.ts";
import { newSessionHref } from "./sidebar.ts";
import { answerSignIn, type SignInCard } from "./sign-in-card.ts";
import {
  type FolderOption,
  folderOptions,
  isPath,
  nextOption,
  type RecentFolder,
  startsIn,
} from "./start-folders.ts";
import { baseName } from "./tree-rows.ts";
import type { Fetched } from "./work.ts";
import { type WorktreeBase, worktreeBase } from "./worktree-base.ts";

/** The folder a new session's address, `#/new/<folder>`, names. */
export function draftPlace(hash: string): string | undefined {
  const folder = /^#\/new\/(.+)$/.exec(hash)?.[1];
  return folder === undefined ? undefined : decodeURIComponent(folder);
}

/** Where a draft starting in `folder`, or in scratch, is shown, apart from the drafts at `taken`. */
export function draftAddress(folder: string, taken: readonly string[]): string {
  const address = newSessionHref(folder || undefined);
  return taken.includes(address) ? `${newSessionHref()}?draft=${crypto.randomUUID()}` : address;
}

/** An agent a draft may start, by the name the machine runs it under. */
export interface DraftAgent {
  id: string;
  label: string;
}

/** A session an agent kept, which a draft may continue. */
export interface DraftKept {
  profileRevision?: string;
  cwd?: string;
  id: string;
  title: string;
}

/** What the user chose when they sent the draft. */
export interface DraftChoice {
  profileRevision?: string;
  cwd: string;
  agent: string;
  /** The name of a new worktree to start in; empty for the folder itself. */
  worktree: string;
  /** A kept session to continue, if any. */
  resume?: string;
  /** The first prompt, as ACP content: its text and the images attached. */
  prompt: ContentBlock[];
  /** Opaque ACP values selected before the session starts. */
  configOptions?: unknown[];
  optionsCwd?: string;
  from?: Fetched;
}

export interface DraftOptions {
  cwd: string;
  options: unknown;
}

/** A machine's environment a draft may start in, and what the draft asks of it. */
export interface DraftMachine {
  /** What it is called. */
  machine: string;
  /** What names the machine whose folders it holds, which its environments share. */
  server?: string;
  agents: readonly DraftAgent[];
  /** The agent chosen at first; the first of `agents` when it is none of them. */
  agent?: string | undefined;
  /** The sessions `agent` kept in `cwd`, to continue one. */
  kept(agent: string, cwd: string): Promise<DraftKept[]>;
  /** The agent's ACP snapshot; null when the capability is unavailable. */
  options?(
    agent: string,
    cwd: string,
    resume?: string,
    worktree?: string,
    from?: Fetched,
    profileRevision?: string,
  ): Promise<DraftOptions>;
  /** What the agent last offered a new conversation, to show while `options` reads it anew. */
  knownOptions?(agent: string, cwd: string): SessionConfigOption[];
  /** Asks the user for another folder, from `from`; none if they chose none. */
  choose(from: string): Promise<string | null>;
  /** What the "Starts in" field offers under it besides scratch. */
  folders?: DraftFolders;
  /** Starts the session; a refusal's reason, if it was refused. */
  start(choice: DraftChoice): Promise<StartRefused | undefined>;
  /** Signing in to the account of the agent `agent` gives. */
  signIn?(agent: () => string): SignIn;
  /** What the prompt completes besides commands, given where the draft starts as it stands. */
  completions?(starts: () => DraftStart): CompletionProvider[];
}

/** An environment the "Machine" field offers. */
export interface MachineOption {
  key: string;
  name: string;
  /** Why no session can start there, while none can. */
  unavailable?: string;
}

/** The environments a draft can be taken to. */
export interface DraftMachines {
  /** The one the draft opened in. */
  key: string;
  list(): MachineOption[];
  /** Tells each change of what `list` gives, until what it returns is called. */
  watch(changed: () => void): () => void;
  /** Reads what a draft needs of the environment `key`. */
  read(key: string): Promise<DraftMachine>;
  /** Told that the draft now starts in the environment `key`, in `folder`. */
  moved(key: string, folder: string): void;
}

export interface DraftParts extends DraftMachine {
  focus?: boolean;
  /** Where else it can start; without it, the machine is only named. */
  machines?: DraftMachines;
  cwd: string;
  worktree?: string;
  from?: Fetched;
  /** The first prompt, written in already for the user to edit. */
  prompt?: string;
  /** The images attached to it already. */
  images?: readonly File[];
  /** Sets the Chat the prompt is written in up as a session's; what it returns lets it go. */
  prepare?(chat: AdroitChat): () => void;
}

/** The folders a draft offers to start in, on the machine it starts on. */
export interface DraftFolders {
  /** The folders sessions started in lately, latest first, and the machine's home folder. */
  places(): Promise<{ recent: RecentFolder[]; home: string | null }>;
  /** The folders completing the path `typed`, each ending in `/`. */
  complete(typed: string, home: string | null): Promise<string[]>;
}

/** How long a typed path rests before the folders completing it are asked for. */
const COMPLETE_MS = 120;

// Each draft's folder list is named apart, for its field to point at.
let drafts = 0;

export interface DraftScreen {
  scratch(): void;
  /** Puts the keys on the prompt. */
  focus(): void;
  /** The folder chosen to start in; empty for a scratch one. */
  folder(): string;
  /** Whether it holds a prompt not yet sent, or is starting its session. */
  unsent(): boolean;
  close(): void;
}

export function draftScreen(frame: Shell, parts: DraftParts): DraftScreen {
  let on: DraftMachine = parts;
  let cwd = parts.cwd;
  const path = element("div", { className: "console-empty-path" }, cwd || "Scratch");
  const where = element("input", {
    type: "text",
    className: "launch-input",
    ariaLabel: "Starts in",
    spellcheck: false,
    autocomplete: "off",
    role: "combobox",
    ariaAutoComplete: "list",
    ariaExpanded: "false",
    value: cwd,
    placeholder: "Scratch",
  });
  const listId = `launch-folders-${++drafts}`;
  where.setAttribute("aria-controls", listId);
  const folderList = element("ul", {
    id: listId,
    className: "launch-folders",
    role: "listbox",
    ariaLabel: "Folders",
    hidden: true,
  });

  const choose = element("button", { type: "button", className: "button" }, "Choose…");
  const machine = element("select", { className: "launch-input", ariaLabel: "Machine" });
  const agent = element("select", { className: "launch-input", ariaLabel: "Agent setup" });
  const offersAgent = (id: string | undefined) => on.agents.some((one) => one.id === id);
  const firstAgent = () => (offersAgent(on.agent) ? on.agent : on.agents[0]?.id) ?? "";
  const listAgents = (chosen: string) => {
    agent.replaceChildren(
      ...on.agents.map((one) => element("option", { value: one.id }, one.label)),
    );
    agent.value = offersAgent(chosen) ? chosen : firstAgent();
  };
  listAgents(firstAgent());
  let pickedAgent: string | undefined;
  const worktree = element("input", {
    className: "launch-input",
    ariaLabel: "New worktree",
    type: "text",
    placeholder: "Work in the folder itself",
    spellcheck: false,
    value: parts.worktree ?? "",
    disabled: !cwd,
  });
  const base = element("select", { className: "launch-input", ariaLabel: "Worktree base" });
  const revision = element("input", {
    className: "launch-input",
    ariaLabel: "Base revision",
    type: "text",
    spellcheck: false,
    placeholder: "Branch, bookmark, commit or revision",
  });
  const revisionFields = element(
    "div",
    { className: "launch-base-fields", hidden: true },
    label("Base revision"),
    revision,
  );
  const baseFields = element(
    "div",
    { className: "launch-base-fields", hidden: true },
    label("Worktree base"),
    base,
    revisionFields,
  );
  const offeredFrom = () =>
    on.server === parts.server && cwd === parts.cwd && worktree.value.trim() === parts.worktree
      ? parts.from
      : undefined;
  let baseChoice: WorktreeBase = offeredFrom() ? "offered" : "current";
  const updateBase = () => {
    const offered = offeredFrom();
    if (baseChoice === "offered" && !offered) baseChoice = "current";
    base.replaceChildren(
      element("option", { value: "current" }, "Current work"),
      ...(offered ? [element("option", { value: "offered" }, "Offered revision")] : []),
      element("option", { value: "revision" }, "Another revision…"),
    );
    base.value = baseChoice;
    baseFields.hidden = !cwd || !worktree.value.trim();
    revisionFields.hidden = baseChoice !== "revision";
  };
  const from = () =>
    cwd && worktree.value.trim()
      ? worktreeBase(baseChoice, revision.value, offeredFrom())
      : undefined;
  updateBase();
  const resume = element("select", { className: "launch-input", ariaLabel: "Continues" });
  const optionStatus = element("span", { className: "launch-option-status", role: "status" });
  const retryOptions = element(
    "button",
    {
      type: "button",
      className: "button launch-options-retry",
      ariaLabel: "Refresh agent options",
      hidden: true,
    },
    "Retry",
  );
  const form = element(
    "div",
    { className: "launch-form" },
    label("Machine"),
    parts.machines ? machine : element("span", { className: "launch-form-where" }, parts.machine),
    label("Starts in"),
    element(
      "div",
      { className: "launch-form-agent" },
      element("div", { className: "launch-where" }, where, folderList),
      choose,
    ),
    label("Agent setup"),
    agent,
    label("New worktree"),
    worktree,
    baseFields,
    label("Continues"),
    resume,
    optionStatus,
    retryOptions,
  );
  const empty = element(
    "div",
    { className: "console-empty", slot: "empty" },
    element(
      "div",
      { className: "console-empty-head" },
      startIcon(),
      element("div", { className: "console-empty-title" }, "New session"),
      path,
    ),
    form,
    element(
      "div",
      { className: "console-legend" },
      element("span", {}, "Send the prompt written below"),
      element("span", { className: "console-legend-keys" }, element("kbd", {}, SEND_KEY)),
    ),
  );
  const chat = document.createElement("adroit-chat");
  chat.className = "draft-chat";
  chat.append(empty);
  const letGo = parts.prepare?.(chat);
  let signIn: SignIn | undefined;
  let signInCard: SignInCard | undefined;
  /** Has the Chat complete and sign in on the machine the draft is on. */
  const answerChat = () => {
    if (on.completions)
      chat.completionProviders = on.completions(() => ({
        cwd,
        worktree: cwd !== "" && worktree.value.trim() !== "",
      }));
    signInCard?.close();
    signIn = on.signIn?.(() => agent.value);
    signInCard = signIn && answerSignIn(chat, signIn);
  };
  answerChat();
  const connection = draftConnection(
    (prompt) => started(prompt),
    signIn && {
      methods: signIn.auth.methods,
      authenticate: async (method) => signIn?.auth.authenticate(method),
    },
  );
  chat.connection = connection;
  if (parts.prompt) chat.draft = parts.prompt;
  if (parts.images?.length) void chat.attach(parts.images);
  frame.center.replaceChildren(element("div", { className: "console draft" }, chat));
  frame.describes(false);
  const crumbs = () =>
    frame.crumbs([
      { icon: "device-desktop", text: on.machine },
      { icon: "folder", text: cwd ? baseName(cwd) : "Scratch", title: cwd },
      { icon: "message-plus", text: "new session" },
    ]);
  crumbs();

  let loadingOptions = false;
  let optionsEpoch = 0;
  let revisionDirty = false;
  let optionsCwd: string | undefined;
  // A prompt sent while the options were read must not start without what was picked.
  let lostPicks: string[] = [];
  const readOptions = async (): Promise<void> => {
    revisionDirty = false;
    const epoch = ++optionsEpoch;
    lostPicks = [];
    connection.offer(
      on.options && !resume.value ? (on.knownOptions?.(agent.value, cwd) ?? []) : [],
    );
    optionsCwd = undefined;
    retryOptions.hidden = true;
    loadingOptions = false;
    let chosenBase: Fetched | undefined;
    try {
      chosenBase = from();
    } catch (error) {
      optionStatus.textContent = reasonOf(error);
      return;
    }
    optionStatus.textContent = "";
    if (!on.options) return;
    loadingOptions = true;
    if (!connection.configOptions?.length) optionStatus.textContent = "Reading agent options…";
    try {
      const folder = resume.value
        ? (keptChoices.find((one) => one.id === resume.value)?.cwd ?? cwd)
        : cwd;
      const read = await on.options(
        agent.value,
        folder,
        resume.value || undefined,
        cwd ? worktree.value.trim() || undefined : undefined,
        chosenBase,
        keptChoices.find((one) => one.id === resume.value)?.profileRevision,
      );
      if (epoch !== optionsEpoch) return;
      lostPicks = connection.refresh(startupOptions(read.options));
      optionsCwd = read.cwd;
      optionStatus.textContent = lostPicks.length ? picksLost(lostPicks) : "";
    } catch (error) {
      if (epoch !== optionsEpoch) return;
      lostPicks = connection.refresh([]);
      optionStatus.replaceChildren(
        "Could not read the agent's options.",
        element("span", { className: "launch-option-reason" }, reasonOf(error)),
      );
      retryOptions.hidden = false;
    } finally {
      if (epoch === optionsEpoch) {
        loadingOptions = false;
      }
    }
  };
  let optionsRead: Promise<void> = Promise.resolve();
  const loadOptions = () => {
    optionsRead = readOptions();
    return optionsRead;
  };
  retryOptions.addEventListener("click", () => void loadOptions());
  resume.addEventListener("change", () => void loadOptions());
  worktree.addEventListener("change", () => {
    updateBase();
    void loadOptions();
  });
  base.addEventListener("change", () => {
    baseChoice = base.value as WorktreeBase;
    updateBase();
    void loadOptions();
  });
  revision.addEventListener("input", () => {
    revisionDirty = true;
    ++optionsEpoch;
    loadingOptions = false;
    connection.offer([]);
    optionsCwd = undefined;
    optionStatus.textContent = "";
    retryOptions.hidden = true;
  });
  revision.addEventListener("change", () => void loadOptions());
  let asked = 0;
  let keptChoices: DraftKept[] = [];
  const listKept = async () => {
    const ask = ++asked;
    keptChoices = [];
    resume.replaceChildren(element("option", { value: "" }, "A new conversation"));
    void loadOptions();
    const kept = await on.kept(agent.value, cwd).catch(() => []);
    if (ask !== asked) return;
    keptChoices = kept;
    resume.append(...kept.map((one) => element("option", { value: one.id }, one.title)));
  };
  const place = (folder: string) => {
    cwd = folder;
    path.textContent = folder || "Scratch";
    worktree.disabled = !folder;
    where.value = folder;
    updateBase();
    crumbs();
    void listKept();
  };
  agent.addEventListener("change", () => {
    pickedAgent = agent.value;
    void listKept();
  });

  // The field lists scratch, the folders used lately and, after a typed
  // path, the folders completing it, as Adroit Chat's start form does.
  let recent: RecentFolder[] = [];
  let home: string | null = null;
  let listing = false;
  let typed = false;
  let active = -1;
  let completed: string[] = [];
  let completing = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const readFolders = () => {
    const read = on;
    recent = [];
    home = null;
    void read.folders
      ?.places()
      .then((found) => {
        if (read !== on) return;
        recent = found.recent;
        home = found.home;
        if (!listing) return;
        // A path written from `~` before home was known is completed now.
        askCompletions();
        drawFolders();
      })
      .catch((error: unknown) => console.debug("The folders used lately could not be read", error));
  };
  readFolders();
  const options = (): FolderOption[] =>
    folderOptions({ recent, completions: completed, typed: typed ? where.value : "", home });
  const drawFolders = () => {
    const shown = options();
    if (active >= shown.length) active = -1;
    let heading: string | null = null;
    const rows: HTMLElement[] = [];
    shown.forEach((option, at) => {
      const group =
        option.kind === "recent"
          ? "Recent"
          : option.kind === "completion"
            ? "Inside the typed folder"
            : null;
      if (group && group !== heading) {
        rows.push(element("li", { className: "group", role: "presentation" }, group));
      }
      heading = group;
      const row = element(
        "li",
        {
          id: `${listId}-${at}`,
          className: `folder ${option.kind}${at === active ? " active" : ""}`,
          role: "option",
          ariaSelected: at === active ? "true" : "false",
          title: option.path || "A folder of its own for the session, outside any project",
        },
        element("span", { className: "launch-folder-name" }, option.name),
        element(
          "span",
          { className: "launch-folder-parent" },
          option.kind === "scratch" ? "no project" : option.parent,
        ),
        ...(option.agent
          ? [
              element(
                "span",
                { className: "launch-folder-by" },
                on.agents.find((one) => one.id === option.agent)?.label ?? option.agent,
              ),
            ]
          : []),
      );
      // The field keeps the keys while a row is clicked.
      row.addEventListener("mousedown", (event) => event.preventDefault());
      row.addEventListener("click", () => takeFolder(option));
      rows.push(row);
    });
    if (shown.length === 0) {
      rows.push(
        element(
          "li",
          { className: "none", role: "presentation" },
          isPath(where.value) ? "No folder inside it" : "No folder matches",
        ),
      );
    }
    folderList.replaceChildren(...rows);
    if (active >= 0) {
      where.setAttribute("aria-activedescendant", `${listId}-${active}`);
      folderList.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    } else where.removeAttribute("aria-activedescendant");
  };
  const askCompletions = () => {
    const asking = ++completing;
    clearTimeout(settle);
    const path = where.value;
    // What completed the path written before must not be taken for this one.
    completed = [];
    if (!on.folders || !typed || !isPath(path)) return;
    const folders = on.folders;
    settle = setTimeout(() => {
      folders.complete(path, home).then(
        (paths) => {
          if (asking !== completing) return;
          completed = paths;
          if (listing) drawFolders();
        },
        () => {
          if (asking === completing) completed = [];
        },
      );
    }, COMPLETE_MS);
  };
  const openFolders = () => {
    if (listing) return;
    listing = true;
    typed = false;
    active = -1;
    completed = [];
    folderList.hidden = false;
    where.ariaExpanded = "true";
    where.placeholder = "Scratch, a folder used lately, or a path";
    drawFolders();
  };
  const closeFolders = () => {
    listing = false;
    typed = false;
    active = -1;
    ++completing;
    clearTimeout(settle);
    folderList.hidden = true;
    where.ariaExpanded = "false";
    where.placeholder = "Scratch";
    where.removeAttribute("aria-activedescendant");
  };
  const takeFolder = (option: FolderOption) => {
    if (option.kind === "completion") {
      where.value = option.path;
      active = -1;
      askCompletions();
      drawFolders();
      return;
    }
    closeFolders();
    if (option.path !== cwd) place(option.path);
    else where.value = cwd;
  };
  // What is left typed in the field is where the session starts: a path,
  // or scratch once the field is emptied; anything else was a filter.
  const takeTyped = () => {
    if (!typed) {
      closeFolders();
      return;
    }
    const written = where.value.trim();
    const named = written === "" ? "" : isPath(written) ? startsIn(written, home) : null;
    // A path from `~` before home is known names no folder the machine takes.
    const folder = named?.startsWith("~") ? null : named;
    closeFolders();
    if (folder !== null && folder !== cwd) place(folder);
    else where.value = cwd;
  };
  where.addEventListener("focus", openFolders);
  where.addEventListener("click", openFolders);
  where.addEventListener("blur", takeTyped);
  where.addEventListener("input", () => {
    if (!listing) openFolders();
    typed = true;
    active = -1;
    askCompletions();
    drawFolders();
  });
  where.addEventListener("keydown", (event) => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openFolders();
      active = nextOption(active, event.key === "ArrowDown" ? 1 : -1, options().length);
      drawFolders();
    } else if (event.key === "Enter" && listing) {
      event.preventDefault();
      const shown = options();
      const option = shown[active];
      // Enter with nothing written and nothing picked keeps the folder chosen.
      if (option) takeFolder(option);
      else if (!typed || isPath(where.value) || where.value.trim() === "") takeTyped();
      else if (shown[0]) takeFolder(shown[0]);
    } else if (event.key === "Escape" && listing) {
      event.preventDefault();
      event.stopPropagation();
      closeFolders();
      where.value = cwd;
    }
  });
  choose.addEventListener("click", async () => {
    closeFolders();
    const asked = on;
    const chosen = await asked.choose(cwd);
    if (chosen !== null && asked === on) place(chosen);
  });

  let machineKey = parts.machines?.key ?? "";
  let machinesDrawn = "";
  const drawMachines = () => {
    const listed = parts.machines?.list() ?? [];
    // Drawn only once it changed: a list the user has open stays.
    const next = JSON.stringify(listed);
    if (next === machinesDrawn) return;
    machinesDrawn = next;
    const chosen = machine.value || machineKey;
    machine.replaceChildren(
      ...listed.map(({ key, name, unavailable }) =>
        element(
          "option",
          { value: key, disabled: unavailable !== undefined, title: unavailable ?? "" },
          unavailable === undefined ? name : `${name} (unavailable)`,
        ),
      ),
    );
    machine.value = chosen;
  };
  drawMachines();
  const unwatchMachines = parts.machines?.watch(drawMachines);
  const arrive = (next: DraftMachine, key: string) => {
    const folder = next.server !== undefined && next.server === on.server ? cwd : "";
    on = next;
    machineKey = key;
    listAgents(pickedAgent ?? firstAgent());
    if (!folder) worktree.value = "";
    closeFolders();
    readFolders();
    answerChat();
    parts.machines?.moved(key, folder);
    place(folder);
  };
  let moves = 0;
  let moving: Promise<string | undefined> | undefined;
  /** Takes the draft to the environment `key`; resolves with why not, if it stays where it is. */
  const moveTo = async (key: string): Promise<string | undefined> => {
    const move = ++moves;
    if (!parts.machines || key === machineKey) {
      optionStatus.textContent = "";
      return undefined;
    }
    optionStatus.textContent = "Reading the machine's agents…";
    try {
      const next = await parts.machines.read(key);
      if (move === moves) arrive(next, key);
      return undefined;
    } catch (error) {
      if (move !== moves) return undefined;
      const reason = reasonOf(error);
      machine.value = machineKey;
      optionStatus.replaceChildren(
        "The machine could not be changed.",
        element("span", { className: "launch-option-reason" }, reason),
      );
      return `The machine could not be changed: ${reason}`;
    }
  };
  machine.addEventListener("change", () => {
    const move = moveTo(machine.value).finally(() => {
      if (moving === move) moving = undefined;
    });
    moving = move;
  });
  let starting = 0;
  async function started(prompt: ContentBlock[]): Promise<StartRefused | undefined> {
    starting++;
    // The prompt goes to the machine chosen when it was sent.
    machine.disabled = true;
    try {
      return await start(prompt);
    } finally {
      starting--;
      machine.disabled = starting > 0;
    }
  }
  async function start(prompt: ContentBlock[]): Promise<StartRefused | undefined> {
    let stayed: string | undefined;
    while (moving) stayed = await moving;
    if (stayed !== undefined) return stayed;
    if (revisionDirty) await loadOptions();
    if (loadingOptions) {
      while (loadingOptions) await optionsRead;
      if (lostPicks.length) return picksLost(lostPicks);
    }
    let chosenBase: Fetched | undefined;
    try {
      chosenBase = from();
    } catch (error) {
      return reasonOf(error);
    }
    const kept = keptChoices.find((one) => one.id === resume.value);
    return on
      .start({
        cwd: resume.value ? (kept?.cwd ?? cwd) : cwd,
        agent: agent.value,
        worktree: cwd ? worktree.value.trim() : "",
        ...(resume.value === "" ? {} : { resume: resume.value }),
        ...(kept?.profileRevision === undefined ? {} : { profileRevision: kept.profileRevision }),
        prompt,
        configOptions: connection.picked(),
        optionsCwd,
        from: chosenBase,
      })
      .catch((error: unknown) => reasonOf(error));
  }
  void listKept();
  const focus = () => {
    // A screen still being put in place takes the focus once it is drawn.
    if (chat.isConnected) chat.focusInput();
    else requestAnimationFrame(() => chat.focusInput());
  };
  if (parts.focus !== false) focus();
  return {
    scratch() {
      worktree.value = "";
      place("");
      focus();
    },
    focus,
    folder() {
      // A key can ask while the field still holds a path not yet taken.
      takeTyped();
      return cwd;
    },
    unsent: () => starting > 0 || chat.draft.trim() !== "" || chat.attachments.length > 0,
    close() {
      ++moves;
      unwatchMachines?.();
      letGo?.();
      signInCard?.close();
    },
  };
}

function picksLost(names: readonly string[]): string {
  return `What was picked for ${names.join(", ")} could not be kept. Pick again before starting.`;
}

function label(text: string): HTMLElement {
  return element("span", { className: "launch-form-label" }, text);
}

function startIcon(): HTMLElement {
  const drawn = icon("message-plus", 28);
  drawn.classList.add("console-empty-icon");
  return drawn;
}
