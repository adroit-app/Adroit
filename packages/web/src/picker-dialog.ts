import { element } from "./dom.ts";
import type { FileReply, RepositoryChoices } from "./folders.ts";
import { isLocal } from "./page-address.ts";
import {
  addressed,
  fileItems,
  type PickerFiles,
  type PickerItem,
  type PickerListed,
  type PickerQuery,
  type PickerRow,
  type PickerSources,
  pageRows,
  pathRows,
  pickerItems,
  pickerQuery,
  pickerRows,
  repositoryQuery,
} from "./picker.ts";
import { pickerFrame, pickerKey } from "./picker-frame.ts";
import { completing } from "./start-folders.ts";

export interface PickerParts {
  /** What is offered, as the page knows it now. */
  sources(): PickerSources;
  /** Asks the machines for what the page does not know yet, telling `changed` as each answers. */
  load(changed: () => void): Promise<{ truncated: boolean }>;
  /** Lists a folder of the machine the window is on. */
  list(path: string, hidden: boolean): Promise<FileReply>;
  browse(): void;
  repositories(query: string): Promise<RepositoryChoices>;
  scratch(command: string[], current: () => boolean): Promise<void>;
  clone(target: string, command: string[] | null, current: () => boolean): Promise<void>;
  choose(row: PickerRow): void;
  terminal(place: string, cwd: string, command: string[]): Promise<void>;
  closed(): void;
}

const LISTED = 100;

const SYMBOLS = {
  session: "message",
  program: "terminal",
  folder: "folder",
  file: "file",
  scratch: "message-plus",
  action: "bolt",
  clone: "folder-plus",
  query: "search",
  page: "link",
} as const;

function symbolOf(row: PickerRow) {
  if (row.waiting) return "bell";
  return row.kind === "program" && row.program.editor !== undefined ? "pencil" : SYMBOLS[row.kind];
}

/** What a row is, in a word. */
function kindOf(row: PickerRow): string {
  switch (row.kind) {
    case "session":
      return row.waiting ? "Waiting" : "Session";
    case "program":
      return row.program.editor === undefined ? "Terminal" : "Editor";
    case "folder":
      return "Folder";
    case "file":
      return "File";
    case "scratch":
    case "action":
      return "Action";
    case "clone":
      return "Clone";
    case "query":
      return "More";
    case "page":
      return "Page";
  }
}

/** A window's temporary search owns no sessions or terminals. */
export function showPicker(parts: PickerParts) {
  let previous = document.activeElement;
  while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
  const { dialog, input, list, closeButton, message, highlight, option } = pickerFrame(
    "Command picker",
    "Go to anything by name",
    "Go to a session, file, folder or action…",
  );
  const count = element("span", { className: "picker-count", role: "status" });
  const help = element(
    "footer",
    { className: "picker-help" },
    count,
    element("span", {}, element("kbd", {}, "Enter"), " Open"),
    element("span", {}, element("kbd", {}, "Ctrl+s"), " Terminal"),
  );
  const browse = element(
    "button",
    { type: "button", className: "picker-browse" },
    "Browse folders…",
  );
  browse.addEventListener("click", () => {
    close(false);
    parts.browse();
  });
  help.append(browse);
  dialog.append(help);
  let closed = false;
  let busy = false;
  let loading = true;
  let problem = "";
  let truncated = false;
  let items: PickerItem[] = [];
  let files: { of: PickerFiles; items: PickerItem[] } | undefined;
  let place: PickerSources["places"][number] | undefined;
  let places: PickerSources["places"] = [];
  let listed: PickerListed | undefined;
  let matched = 0;
  let offered: RepositoryChoices = { handled: false, choices: [], truncated: false };
  let pending: string[] | null | undefined;
  let searches = 0;
  let searching = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let rows: PickerRow[] = [];
  let selected = 0;
  // Whether the user moved to the row, which then stays theirs as more is found.
  let moved = false;
  const close = (restore = true) => {
    if (closed) return;
    closed = true;
    searches++;
    clearTimeout(searchTimer);
    dialog.close();
    dialog.remove();
    parts.closed();
    if (restore && previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
  const choose = (row: PickerRow) => {
    if (row.kind === "query") {
      type(row.query);
      return;
    }
    if (row.kind === "scratch") {
      close(false);
      parts.choose(row);
      return;
    }
    if (row.kind === "clone") {
      void openTerminal(row, null);
      return;
    }
    close();
    parts.choose(row);
  };
  const openTerminal = async (row: PickerRow | undefined, command: string[] | null) => {
    if (!row || row.kind === "query" || row.kind === "action" || row.kind === "page" || busy)
      return;
    busy = true;
    problem = "";
    draw();
    try {
      if (row.kind === "scratch") await parts.scratch(command ?? [], () => !closed);
      else if (row.kind === "clone") await parts.clone(row.target, command, () => !closed);
      else if (row.cwd !== null) await parts.terminal(row.place, row.cwd, command ?? []);
      close(false);
    } catch (error) {
      if (!closed) problem = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
      if (!closed) {
        draw();
        input.focus();
      }
    }
  };
  /** Takes what is offered afresh, as the page or a machine told more. */
  const gather = () => {
    const sources = parts.sources();
    places = sources.places;
    place = places[0];
    items = pickerItems(sources);
    const { files: of } = sources;
    if (of !== files?.of) files = of && { of, items: fileItems(of, sources) };
  };
  const type = (text: string) => {
    input.value = text;
    lookup();
    input.focus();
  };
  const find = (query: PickerQuery) => {
    if (query.kind === "path")
      return { rows: place ? pathRows(items, query.path, place, listed) : [], start: 0 };
    const found = pickerRows(files ? [...items, ...files.items] : items, query, offered);
    const pages = pageRows(input.value, places);
    if (pages.some((row) => row.kind === "page" && isLocal(row.url)))
      return { rows: [...pages, ...found.rows], start: 0 };
    // An address of the web may name a repository first.
    return { ...found, rows: [...found.rows, ...pages] };
  };
  const draw = (reset = false) => {
    if (closed) return;
    if (reset) moved = false;
    const key = moved ? rows[selected]?.key : undefined;
    const query = pickerQuery(input.value);
    const words = query.kind === "path" ? [] : query.words;
    const found = find(query);
    matched = found.rows.length;
    rows = found.rows.slice(0, LISTED);
    const kept = key === undefined ? -1 : rows.findIndex((row) => row.key === key);
    selected = kept < 0 ? Math.min(found.start, Math.max(0, rows.length - 1)) : kept;
    // Opened, it has nothing to be scrolled from, and asking lays the page out.
    const first = list.childElementCount === 0;
    const scrolled = reset || first ? 0 : list.scrollTop;
    list.replaceChildren();
    rows.forEach((row, index) => {
      const made = option(row, index, symbolOf(row), kindOf(row), words);
      made.disabled = busy;
      made.addEventListener("pointermove", () => {
        pending = undefined;
        moved = true;
        selected = index;
        highlight(selected);
      });
      made.addEventListener("click", () => {
        if (!busy) choose(row);
      });
      list.append(made);
    });
    if (rows.length === 0)
      list.append(
        element(
          "p",
          { className: "picker-empty" },
          input.value.includes("@")
            ? "No matching sessions. Try @waiting, @running or @idle."
            : searching || loading
              ? "Looking…"
              : "No matches. Try part of a name, or a path from / or ~.",
        ),
      );
    count.textContent =
      matched > rows.length
        ? `${rows.length} of ${matched} matches`
        : `${rows.length} ${rows.length === 1 ? "match" : "matches"}`;
    message.textContent = busy
      ? "Opening terminal…"
      : problem ||
        offered.problem ||
        (loading
          ? "Reading folders and files…"
          : searching
            ? pickerQuery(input.value).kind === "path"
              ? "Reading the folder…"
              : "Searching repositories…"
            : offered.truncated
              ? "More repositories may match. Keep typing to narrow them."
              : truncated && !offered.handled
                ? "Some folders or files are left out. Type a path from / or ~ to reach them."
                : "> for actions, @waiting or @running for sessions, / or ~ for a path");
    message.classList.toggle("problem", (problem || offered.problem || "") !== "");
    input.disabled = busy;
    browse.disabled = busy;
    list.setAttribute("aria-busy", String(loading || searching));
    if (!first) list.scrollTop = scrolled;
    highlight(selected);
  };
  const listing = async (typed: string): Promise<PickerListed | undefined> => {
    const at = completing(typed.trim() === "~" ? "~/" : typed, place?.home ?? null);
    if (!at) return undefined;
    const reply = await parts.list(at.folder, at.prefix.startsWith("."));
    // What is typed may name nothing yet; the rows say so by being empty.
    return reply.op === "listed" ? { folder: reply.path, entries: reply.entries } : undefined;
  };
  /** Whether what is chosen is known only once what is asked for has answered. */
  const awaiting = () => {
    if (input.value.trim() === "") return false;
    if (rows.length === 0) return searching || loading;
    return searching && (addressed(input.value) || pickerQuery(input.value).kind === "path");
  };
  /** Does what was pressed for before there was a row to do it to. */
  const settle = () => {
    if (pending === undefined || awaiting()) return;
    const command = pending;
    pending = undefined;
    const row = rows[selected];
    if (!row) return;
    if (command === null) choose(row);
    else void openTerminal(row, command);
  };
  const lookup = () => {
    offered = { handled: false, choices: [], truncated: false };
    listed = undefined;
    pending = undefined;
    problem = "";
    const search = ++searches;
    clearTimeout(searchTimer);
    const typed = input.value;
    const path = pickerQuery(typed).kind === "path";
    searching = path || repositoryQuery(typed);
    draw(true);
    if (!searching) return;
    searchTimer = setTimeout(
      () => {
        const asked = path
          ? listing(typed).then((found) => () => {
              listed = found;
            })
          : parts.repositories(typed).then((found) => () => {
              offered = found;
            });
        void asked
          .then((take) => {
            if (closed || search !== searches) return;
            take();
            draw();
          })
          .catch((error) => {
            if (closed || search !== searches) return;
            problem = error instanceof Error ? error.message : String(error);
            draw();
          })
          .finally(() => {
            if (closed || search !== searches) return;
            searching = false;
            draw();
            settle();
          });
      },
      path ? 50 : 150,
    );
  };
  input.addEventListener("input", lookup);
  closeButton.addEventListener("click", () => close());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const pressed = pickerKey(event);
    if (pressed === "close") {
      event.preventDefault();
      close();
      return;
    }
    if (busy) return;
    if (event.key !== "Enter") pending = undefined;
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (awaiting()) pending = [];
      else void openTerminal(rows[selected], []);
      return;
    }
    const into = rows[selected];
    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      event.target === input &&
      into?.kind === "folder" &&
      pickerQuery(input.value).kind === "path"
    ) {
      event.preventDefault();
      type(into.path === "/" ? "/" : `${into.path}/`);
      return;
    }
    if (pressed) {
      pending = undefined;
      event.preventDefault();
      moved = true;
      if (rows.length) selected = (selected + pressed + rows.length) % rows.length;
      highlight(selected, true);
      input.focus();
    } else if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (awaiting()) {
        pending = null;
        return;
      }
      const row = rows[selected];
      if (row) choose(row);
    }
  });
  document.body.append(dialog);
  gather();
  dialog.showModal();
  input.focus();
  lookup();
  if (selected > 0) highlight(selected, true);
  // Every machine and every list answers on its own, several within a frame:
  // what they told is drawn once for all of them.
  let telling = false;
  const told = () => {
    if (telling) return;
    telling = true;
    requestAnimationFrame(() => {
      telling = false;
      drawTold();
    });
  };
  const drawTold = () => {
    if (closed) return;
    const homeless = !place?.home;
    gather();
    if (homeless && place?.home && input.value.trimStart().startsWith("~")) {
      const held = pending;
      lookup();
      pending = held;
      return;
    }
    draw();
    settle();
  };
  void parts
    .load(told)
    .then((loaded) => {
      truncated = loaded.truncated;
    })
    .catch((error) => {
      problem = error instanceof Error ? error.message : String(error);
    })
    .finally(() => {
      loading = false;
      told();
    });
  return { close, update: told };
}
