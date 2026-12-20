// The page's keys: where they are, and what each action does there.

import { moveInChat } from "./chat-keys.ts";
import { shiftClick } from "./dom.ts";
import { focusMode, insideChat } from "./focus-mode.ts";
import { showKeyList } from "./key-list.ts";
import { pageFirst } from "./key-order.ts";
import { type Action, type Area, Keys, keyName } from "./keys.ts";
import type { Restarted } from "./server.ts";
import type { Shell } from "./shell.ts";
import type { OpenWhere } from "./sidebar.ts";
import { SAVE_EVENT } from "./text-editor.ts";

/** The tree row the keys are on: a session, a folder to start terminals in, or neither. */
export interface Row {
  session?: string;
  terminal?: string;
  /** Empty for a scratch folder, null to ask for one. */
  cwd?: string | null;
  /** The code of the conversation the row is of, or whose terminals it holds. */
  conversation?: string;
  /** The fingerprint of the machine the row is of. */
  machine?: string;
}

export interface KeyParts {
  picker?(): void;
  layout?(action: Action): void;
  /** Moves between the panes of the content, which has the focus; false when none lies that way. */
  move?(action: Action): boolean;
  /** Tells that `action` moves into the content from the tree or the details. */
  enter?(action: Action): void;
  /** Shows the session that needs the user `step` after the one shown. */
  waiting(step: 1 | -1): void;
  /** Starts drafting a new session. */
  draft(): void;
  /** Starts drafting a new session, at `where`, in the folder of the tree row selected, or of what is shown. */
  draftHere?(row: Row | undefined, where: OpenWhere): void;
  /** Starts drafting a new session that continues a kept conversation. */
  resume?(machine?: string): void;
  /** Opens the settings of the machine the window is on. */
  settings?(): void;
  /** Opens the settings' page about Adroit. */
  about?(): void;
  rename?(id?: string, machine?: string): void;
  /** Opens `command` in a terminal, at `where`, in the folder of the tree row selected, or of what is shown. */
  terminal?(command: string[], row: Row | undefined, where: OpenWhere): void;
  /** Restarts, after asking, `what` on the machine `machine`, or else on the window's. */
  restart?(what: Restarted, machine: string | undefined): void;
  /** Whether the tree row selected, or else what is shown, is something to stop. */
  stops?(row: Row | undefined): boolean;
  /**
   * Stops the session, terminal or editor of the tree row selected, or the one
   * shown; forgets a session already stopped. `area` is where it was asked for.
   */
  stop?(row: Row | undefined, area: Area): void;
  forget?(row: Row | undefined): void;
  /** Zooms the window a level in or out, or back to the zoom the settings keep. */
  zoom?(step: 1 | -1 | 0): void;
  /** Takes the keys away from the page when aborted. */
  signal?: AbortSignal;
}

/** Binds the page's keys, and gives what runs an action as its key would. */
export function bindKeys(frame: Shell, parts: KeyParts): (action: Action) => void {
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  const keys = new Keys();
  const where = () => areaOf(frame, deepActive());
  const announce = (pending?: string) => {
    const active = deepActive();
    const editor = active?.closest<HTMLElement>(".neovim");
    const area = where();
    frame.keysAt(area, pending, focusMode(area, editor?.dataset.mode, insideChat(active)));
  };
  const run = (action: Action, area: Area) => {
    if (
      action.startsWith("tab.") ||
      action.startsWith("pane.") ||
      /^window\.(wider|narrower|taller|shorter)$/.test(action)
    )
      return parts.layout?.(action);
    if (action.startsWith("details.tab ")) return detailsTab(frame, Number(action.slice(-1)));
    switch (action) {
      case "file.new":
      case "directory.new":
        deepActive()
          ?.closest(".files")
          ?.dispatchEvent(
            new CustomEvent("adroit-create-entry", {
              detail: action === "directory.new",
            }),
          );
        return;
      case "file.mark":
      case "file.copy":
      case "file.move":
      case "file.paste":
      case "file.trash":
        deepActive()
          ?.closest(".files")
          ?.dispatchEvent(
            new CustomEvent("adroit-file-operation", { detail: action.slice("file.".length) }),
          );
        return;
      case "keys.help":
        return showKeyList(area);
      case "zoom.in":
        return parts.zoom?.(1);
      case "zoom.out":
        return parts.zoom?.(-1);
      case "zoom.reset":
        return parts.zoom?.(0);
      case "tree.toggle":
        return frame.toggle("sidebar");
      case "details.toggle":
        return frame.toggle("details");
      case "shell.open":
        return parts.terminal?.([], selectedRow(frame), "here");
      case "shell.open_tab":
        return parts.terminal?.([], selectedRow(frame), "tab");
      case "editor.save":
        deepActive()?.closest(".text-editor")?.dispatchEvent(new Event(SAVE_EVENT));
        return;
      case "filter":
        frame.toggle("sidebar", true);
        frame.sidebar.querySelector<HTMLInputElement>(".filter-field-input")?.focus();
        return;
      case "session.resume":
        return parts.resume?.(selectedRow(frame)?.machine);
      case "session.stop":
        return parts.stop?.(selectedRow(frame), area);
      case "session.forget":
        return parts.forget?.(selectedRow(frame));
      case "server.restart":
        return parts.restart?.("server", selectedRow(frame)?.machine);
      case "terminal_host.restart":
        return parts.restart?.("terminal_host", selectedRow(frame)?.machine);
      case "settings.open":
        if (parts.settings) return parts.settings();
        location.hash = "#/settings";
        return;
      case "about.open":
        return parts.about?.();
      case "picker.open":
        return parts.picker?.();
      case "window.left":
      case "window.right":
      case "window.up":
      case "window.down":
      case "window.next":
      case "window.prev":
      case "window.top":
      case "window.bottom":
        if (moveInChat(deepActive(), action)) return;
        if (inContent(frame) && parts.move?.(action)) return;
        if (action !== "window.up" && action !== "window.down")
          movePane(frame, action, area, parts.enter);
        return;
      case "waiting.next":
        return parts.waiting(1);
      case "waiting.prev":
        return parts.waiting(-1);
      case "session.new":
        return parts.draft();
      case "session.here":
        return parts.draftHere?.(selectedRow(frame), "here");
      case "session.here_tab":
        return parts.draftHere?.(selectedRow(frame), "tab");
      case "session.rename": {
        const active = deepActive();
        return parts.rename?.(
          active?.dataset.session,
          active?.closest<HTMLElement>("[data-machine]")?.dataset.machine,
        );
      }
      case "cursor.down":
        return moveRow(frame, 1);
      case "cursor.up":
        return moveRow(frame, -1);
      case "cursor.first":
        return moveRow(frame, -Infinity);
      case "cursor.last":
        return moveRow(frame, Infinity);
      case "cursor.go":
        return deepActive()?.click();
      case "cursor.go_tab": {
        const row = deepActive();
        if (row) shiftClick(row);
        return;
      }
      case "cursor.fold":
        return fold(frame);
      case "prompt.write":
        return write(frame);
      case "chat.read":
        moveInChat(deepActive(), action);
        return;
      case "prompt.leave":
        return leave(frame);
    }
  };
  // The keys the page took itself, which its other listener then sees taken.
  const took = new WeakSet<Event>();
  const takeKey = (event: KeyboardEvent) => {
    if (took.has(event)) return;
    // A key the focused part already took, one composing text, or one
    // pressed in a dialog over the page is not the page's.
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]"))
      return;
    const name = keyName(event, mac, keys.prefixed);
    if (name === undefined) return;
    const area = where();
    const pressed = keys.press(name, area);
    if (pressed.pending !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      took.add(event);
      announce(pressed.pending);
      return;
    }
    if (pressed.run === "session.stop" && !takesStop(parts)) {
      announce();
      return;
    }
    if (pressed.run !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      took.add(event);
      // Held down, the keys that stop a session would go on to forget it.
      if ((pressed.run === "keys.help" || pressed.run === "session.stop") && event.repeat) return;
      run(pressed.run, area);
    }
    announce(keys.repeating ? "REPEAT" : undefined);
  };
  // Any key but a further step ends repeating, before a view can take it.
  document.addEventListener(
    "keydown",
    (event) => {
      if (!keys.repeating || recorded(event)) return;
      const name = keyName(event, mac, false);
      if (name === undefined || keys.continues(name, where())) return;
      keys.reset();
      announce();
    },
    { capture: true, signal: parts.signal },
  );
  // A key being recorded is the recording's, whatever it is bound to.
  const recorded = (event: KeyboardEvent) =>
    event.target instanceof Element && event.target.closest(".recording") !== null;
  const first = (event: KeyboardEvent) => {
    const name = keyName(event, mac, keys.prefixed);
    return name !== undefined && pageFirst(where(), name, keys.pending !== undefined);
  };
  document.addEventListener(
    "keydown",
    (event) => {
      if (!recorded(event) && first(event)) takeKey(event);
    },
    { capture: true, signal: parts.signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (!recorded(event) && !first(event)) takeKey(event);
    },
    { signal: parts.signal },
  );
  // WebKit goes back in the history on a Backspace nothing took, leaving
  // what is shown.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Backspace" || event.ctrlKey || event.altKey || event.metaKey) return;
      const active = deepActive();
      if (active === undefined || active instanceof HTMLSelectElement || !writes(active))
        event.preventDefault();
    },
    { signal: parts.signal },
  );
  // The tree draws its rows afresh and gives the focus back to the same
  // row, which keeps the keys typed so far; any other move forgets them.
  let focused: string | undefined;
  let editor: HTMLElement | undefined;
  const focusRoots = new Set<ShadowRoot>();
  const shadowFocusChanged = () => queueMicrotask(focusChanged);
  const modes = new MutationObserver(() =>
    announce(keys.pending ?? (keys.repeating ? "REPEAT" : undefined)),
  );
  parts.signal?.addEventListener(
    "abort",
    () => {
      modes.disconnect();
      for (const root of focusRoots) {
        root.removeEventListener("focusin", shadowFocusChanged);
        root.removeEventListener("focusout", shadowFocusChanged);
      }
      focusRoots.clear();
    },
    { once: true },
  );
  const focusChanged = () => {
    if (parts.signal?.aborted) return;
    const key = deepActive()?.dataset.key;
    // A step moves the focus itself, so only a key or a press ends repeating.
    if (key === undefined || key !== focused) keys.forgetTyped();
    focused = key;
    const active = deepActive();
    // Focus moving inside one Chat can be retargeted to the same host and
    // never reach the document. Hear those moves at each open shadow root.
    const roots = new Set<ShadowRoot>();
    if (active?.shadowRoot) roots.add(active.shadowRoot);
    let node: Node | undefined = active;
    while (node) {
      const root = node.getRootNode();
      if (!(root instanceof ShadowRoot)) break;
      roots.add(root);
      node = root.host;
    }
    for (const root of focusRoots)
      if (!roots.has(root)) {
        root.removeEventListener("focusin", shadowFocusChanged);
        root.removeEventListener("focusout", shadowFocusChanged);
        focusRoots.delete(root);
      }
    for (const root of roots)
      if (!focusRoots.has(root)) {
        root.addEventListener("focusin", shadowFocusChanged);
        root.addEventListener("focusout", shadowFocusChanged);
        focusRoots.add(root);
      }
    const next = active?.closest<HTMLElement>(".neovim") ?? undefined;
    if (next !== editor) {
      modes.disconnect();
      editor = next;
      if (editor) modes.observe(editor, { attributes: true, attributeFilter: ["data-mode"] });
    }
    const holding = active && paneOf(frame, active);
    for (const pane of panes(frame)) pane.classList.toggle("focused", pane === holding);
    announce(keys.pending ?? (keys.repeating ? "REPEAT" : undefined));
  };
  document.addEventListener("focusin", focusChanged, { signal: parts.signal });
  document.addEventListener(
    "pointerdown",
    () => {
      keys.reset();
      announce();
    },
    { capture: true, signal: parts.signal },
  );
  // WebKit, which draws the desktop app, focuses no link it is clicked on,
  // and nothing at all for a click between the rows: the tree takes the
  // focus itself, on the row clicked or else the one shown. It does so ahead
  // of the row, which may move the focus on to what it opens.
  frame.sidebar.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest<HTMLElement>("[data-key]") ?? null;
      const control = target?.closest("a, button, input, textarea, select, [contenteditable]");
      if (control && control !== row) return;
      if (row) row.focus();
      else if (paneOf(frame, deepActive() ?? document.body) !== frame.sidebar)
        focusPane(frame, frame.sidebar);
    },
    { capture: true, signal: parts.signal },
  );
  // Disabling the focused input can leave focus on body without a focusin.
  document.addEventListener("focusout", () => queueMicrotask(focusChanged), {
    signal: parts.signal,
  });
  focusChanged();
  return (action) => run(action, where());
}

/** The element with the focus, looked for inside the shadow roots it opens. */
function deepActive(): HTMLElement | undefined {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLElement ? active : undefined;
}

// The tree row the keys are on, when they are on one.
function selectedRow(frame: Shell): Row | undefined {
  const row = deepActive()?.closest<HTMLElement>("[data-key]");
  if (!row || !frame.sidebar.contains(row)) return undefined;
  const cwd = row.dataset.terminalChoose === undefined ? row.dataset.terminalCwd : null;
  const machine = row.closest<HTMLElement>("[data-machine]")?.dataset.machine;
  return {
    ...(machine === undefined ? {} : { machine }),
    ...(row.dataset.session === undefined ? {} : { session: row.dataset.session }),
    ...(row.dataset.terminal === undefined ? {} : { terminal: row.dataset.terminal }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(row.dataset.conversation === undefined ? {} : { conversation: row.dataset.conversation }),
  };
}

// The details' tab numbered `number`, of those they have, and the details with it.
function detailsTab(frame: Shell, number: number): void {
  frame.toggle("details", true);
  const tabs =
    frame.details
      .querySelector(".panel-tabs")
      ?.querySelectorAll<HTMLButtonElement>(":scope > .panel-tab:not([hidden])") ?? [];
  tabs[number - 1]?.click();
}

function areaOf(frame: Shell, active: HTMLElement | undefined): Area {
  if (active === undefined) return "content";
  if (active.closest(".term-view")) return "terminal";
  if (active.closest(".text-editor-text, .text-editor-name")) return "editor";
  if (writes(active)) return "prompt";
  if (active.closest(".files")) return "files";
  const pane = paneOf(frame, active);
  return pane === frame.sidebar
    ? "tree"
    : pane === frame.details.parentElement
      ? "details"
      : "content";
}

function writes(element: HTMLElement): boolean {
  if (element.isContentEditable || element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLSelectElement) return true;
  return (
    element instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(
      element.type,
    )
  );
}

/**
 * Whether stopping is for the page, rather than deleting in the text being
 * written: a field beside the conversation, as a filter or a name, is not of
 * what would be stopped, and a draft has nothing to stop.
 */
function takesStop(parts: KeyParts): boolean {
  const active = deepActive();
  if (!active || !writes(active)) return true;
  const own =
    active.closest(".term-view, .text-editor-text") !== null ||
    (insideChat(active) && !active.closest(".transcript-search"));
  return own && parts.stops?.(undefined) !== false;
}

function panes(frame: Shell): HTMLElement[] {
  return [frame.sidebar, frame.center, frame.details.parentElement]
    .filter((pane): pane is HTMLElement => pane instanceof HTMLElement)
    .filter((pane) => pane.getClientRects().length > 0);
}

/** The pane `active` is in; a shadow root's host stands for what is inside it. */
function paneOf(frame: Shell, active: HTMLElement): HTMLElement | undefined {
  let node: Node | null = active;
  while (node) {
    const found = panes(frame).find((pane) => pane.contains(node));
    if (found) return found;
    const root = node.getRootNode();
    node = root instanceof ShadowRoot ? root.host : null;
  }
  return undefined;
}

/** Whether the content has the focus, as it does while nothing has. */
function inContent(frame: Shell): boolean {
  const active = deepActive();
  return ((active && paneOf(frame, active)) ?? frame.center) === frame.center;
}

function movePane(
  frame: Shell,
  action: Action,
  area: Area,
  enter?: (action: Action) => void,
): void {
  const shown = panes(frame);
  const active = deepActive();
  const at = active === undefined ? -1 : shown.indexOf(paneOf(frame, active) ?? frame.center);
  const from = at < 0 ? shown.indexOf(frame.center) : at;
  const last = shown.length - 1;
  const to =
    action === "window.left"
      ? Math.max(0, from - 1)
      : action === "window.right"
        ? Math.min(last, from + 1)
        : action === "window.next"
          ? (from + 1) % shown.length
          : action === "window.prev"
            ? (from + last) % shown.length
            : action === "window.top"
              ? 0
              : last;
  const pane = shown[to];
  if (
    pane !== undefined &&
    (to !== from || area === "prompt" || area === "editor" || area === "terminal")
  ) {
    if (to !== from && pane === frame.center) enter?.(action);
    focusPane(frame, pane);
  }
}

function focusPane(frame: Shell, pane: HTMLElement): void {
  if (pane === frame.sidebar) {
    const row =
      pane.querySelector<HTMLElement>('[data-key][aria-current="page"]') ??
      pane.querySelector<HTMLElement>("[data-key]");
    if (row) {
      row.focus();
      return;
    }
  }
  pane.focus();
}

function rows(frame: Shell): HTMLElement[] {
  return [...frame.sidebar.querySelectorAll<HTMLElement>("[data-key]")];
}

function moveRow(frame: Shell, step: number): void {
  const all = rows(frame);
  const active = deepActive()?.closest<HTMLElement>("[data-key]");
  const at = active ? all.indexOf(active) : -1;
  const to =
    step === Infinity
      ? all.length - 1
      : step === -Infinity
        ? 0
        : Math.min(all.length - 1, Math.max(0, at < 0 ? 0 : at + step));
  const row = all[to];
  row?.focus();
  row?.scrollIntoView({ block: "nearest" });
}

/** Folds the row the keys are on, or goes to the row it sits under. */
function fold(frame: Shell): void {
  const active = deepActive()?.closest<HTMLElement>("[data-key]");
  if (!active) return;
  if (active.ariaExpanded === "true") {
    active.click();
    return;
  }
  const all = rows(frame);
  const depth = Number(active.dataset.depth);
  const above = all
    .slice(0, all.indexOf(active))
    .reverse()
    .find((row) => Number(row.dataset.depth) < depth);
  above?.focus();
}

function write(frame: Shell): void {
  const content = frame.center.querySelector<HTMLElement>(".content-pane.focused") ?? frame.center;
  const chat = content.querySelector("adroit-chat");
  if (chat && chat.getClientRects().length > 0) chat.focusInput();
  else content.querySelector<HTMLElement>(".term-input:not(:disabled)")?.focus();
}

/** Leaves the text being written for the pane it is in. */
function leave(frame: Shell): void {
  const active = deepActive();
  const pane = (active && paneOf(frame, active)) ?? frame.center;
  active?.blur();
  focusPane(frame, pane);
}
