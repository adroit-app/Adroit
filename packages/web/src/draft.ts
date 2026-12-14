// A new session before it starts, as Adroit drafts one: where it starts and
// with which agent in a card, and its first prompt written below in the
// Chat's own composer; sending the prompt starts it.

import type { ContentBlock } from "@adroit-app/chat-core";
import type { AdroitChat } from "@adroit-app/chat-ui";
import { type StartupControl, startupControls, startupValues } from "@next-adroit/chat";
import { element } from "./dom.ts";
import { draftConnection } from "./draft-connection.ts";
import { icon } from "./icons.ts";
import { reasonOf } from "./reason.ts";
import { SEND_KEY, type Shell } from "./shell.ts";
import { baseName } from "./tree-rows.ts";
import type { Fetched } from "./work.ts";
import { type WorktreeBase, worktreeBase } from "./worktree-base.ts";

/** The folder a new session's address, `#/new/<folder>`, names. */
export function draftPlace(hash: string): string | undefined {
  const folder = /^#\/new\/(.+)$/.exec(hash)?.[1];
  return folder === undefined ? undefined : decodeURIComponent(folder);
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

export interface DraftParts {
  focus?: boolean;
  machine: string;
  agents: readonly DraftAgent[];
  cwd: string;
  worktree?: string;
  from?: Fetched;
  /** The first prompt, written in already for the user to edit. */
  prompt?: string;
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
  /** Asks the user for another folder, from `from`; none if they chose none. */
  choose(from: string): Promise<string | null>;
  /** Starts the session; a refusal's reason, if it was refused. */
  start(choice: DraftChoice): Promise<string | undefined>;
  /** Sets the Chat the prompt is written in up as a session's; what it returns lets it go. */
  prepare?(chat: AdroitChat): () => void;
}

export interface DraftScreen {
  scratch(): void;
  /** Puts the keys on the choice of a kept conversation to continue. */
  resume(): void;
  /** Puts the keys on the prompt. */
  focus(): void;
  close(): void;
}

export function draftScreen(frame: Shell, parts: DraftParts): DraftScreen {
  let cwd = parts.cwd;
  const path = element("div", { className: "console-empty-path" }, cwd || "Scratch");
  const where = element("input", {
    type: "text",
    className: "launch-input",
    ariaLabel: "Starts in",
    spellcheck: false,
    value: cwd,
    placeholder: "Scratch",
  });

  const choose = element("button", { type: "button", className: "button" }, "Choose…");
  const agent = element(
    "select",
    { className: "launch-input", ariaLabel: "Agent setup" },
    ...parts.agents.map((one) => element("option", { value: one.id }, one.label)),
  );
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
    cwd === parts.cwd && worktree.value.trim() === parts.worktree ? parts.from : undefined;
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
  const optionFields = element("div", { className: "launch-option-fields" });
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
    element("span", { className: "launch-form-where" }, parts.machine),
    label("Starts in"),
    element("div", { className: "launch-form-agent" }, where, choose),
    label("Agent setup"),
    agent,
    label("New worktree"),
    worktree,
    baseFields,
    label("Continues"),
    resume,
    optionFields,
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
  chat.connection = draftConnection((prompt) => started(prompt));
  if (parts.prompt) chat.draft = parts.prompt;
  frame.center.replaceChildren(element("div", { className: "console draft" }, chat));
  frame.describes(false);
  const crumbs = () =>
    frame.crumbs([
      { icon: "device-desktop", text: parts.machine },
      { icon: "folder", text: cwd ? baseName(cwd) : "Scratch", title: cwd },
      { icon: "message-plus", text: "new session" },
    ]);
  crumbs();

  let loadingOptions = false;
  let optionsEpoch = 0;
  let revisionDirty = false;
  let controls: StartupControl[] = [];
  let optionsCwd: string | undefined;
  const changes = new Map<string, string | boolean>();
  const readOptions = async (): Promise<void> => {
    revisionDirty = false;
    const epoch = ++optionsEpoch;
    controls = [];
    optionsCwd = undefined;
    changes.clear();
    optionFields.replaceChildren();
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
    if (!parts.options) return;
    loadingOptions = true;
    optionStatus.textContent = "Reading agent options…";
    try {
      const folder = resume.value
        ? (keptChoices.find((one) => one.id === resume.value)?.cwd ?? cwd)
        : cwd;
      const read = await parts.options(
        agent.value,
        folder,
        resume.value || undefined,
        cwd ? worktree.value.trim() || undefined : undefined,
        chosenBase,
        keptChoices.find((one) => one.id === resume.value)?.profileRevision,
      );
      if (epoch !== optionsEpoch) return;
      controls = startupControls(read.options);
      optionsCwd = read.cwd;
      for (const control of controls) {
        if (typeof control.value === "boolean") {
          const input = element("input", {
            type: "checkbox",
            ariaLabel: control.name,
            checked: control.value,
          });
          input.addEventListener("change", () => changes.set(control.id, input.checked));
          optionFields.append(label(control.name), input);
        } else {
          const input = element("select", { className: "launch-input", ariaLabel: control.name });
          let group: HTMLOptGroupElement | undefined;
          for (const choice of control.choices ?? []) {
            const option = element("option", { value: choice.value }, choice.name);
            if (choice.group) {
              if (!group || group.label !== choice.group) {
                group = element("optgroup", { label: choice.group });
                input.append(group);
              }
              group.append(option);
            } else {
              group = undefined;
              input.append(option);
            }
          }
          input.value = control.value;
          input.addEventListener("change", () => changes.set(control.id, input.value));
          optionFields.append(label(control.name), input);
        }
      }
      optionStatus.textContent = "";
    } catch (error) {
      if (epoch !== optionsEpoch) return;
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
    controls = [];
    changes.clear();
    optionsCwd = undefined;
    optionFields.replaceChildren();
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
    const kept = await parts.kept(agent.value, cwd).catch(() => []);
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
  agent.addEventListener("change", () => void listKept());
  where.addEventListener("change", () => {
    const typed = where.value.trim();
    if (typed !== cwd) place(typed);
  });
  choose.addEventListener("click", async () => {
    const chosen = await parts.choose(cwd);
    if (chosen !== null) place(chosen);
  });
  async function started(prompt: ContentBlock[]): Promise<string | undefined> {
    if (revisionDirty) await loadOptions();
    while (loadingOptions) await optionsRead;
    let chosenBase: Fetched | undefined;
    try {
      chosenBase = from();
    } catch (error) {
      return reasonOf(error);
    }
    const kept = keptChoices.find((one) => one.id === resume.value);
    return parts
      .start({
        cwd: resume.value ? (kept?.cwd ?? cwd) : cwd,
        agent: agent.value,
        worktree: cwd ? worktree.value.trim() : "",
        ...(resume.value === "" ? {} : { resume: resume.value }),
        ...(kept?.profileRevision === undefined ? {} : { profileRevision: kept.profileRevision }),
        prompt,
        configOptions: startupValues(controls, changes),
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
    resume() {
      if (resume.isConnected) resume.focus();
      else requestAnimationFrame(() => resume.focus());
    },
    focus,
    close() {
      letGo?.();
    },
  };
}

function label(text: string): HTMLElement {
  return element("span", { className: "launch-form-label" }, text);
}

function startIcon(): HTMLElement {
  const drawn = icon("message-plus", 28);
  drawn.classList.add("console-empty-icon");
  return drawn;
}
