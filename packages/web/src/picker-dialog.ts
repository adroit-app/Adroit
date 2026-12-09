import { element } from "./dom.ts";
import type { FolderOffers, RepositoryChoices } from "./folders.ts";
import { icon } from "./icons.ts";
import { keyName } from "./keys.ts";
import { type PickerRow, pickerRows, repositoryQuery } from "./picker.ts";
import type { Session } from "./sessions.ts";

export interface PickerParts {
  sessions(): readonly Session[];
  folders(): Promise<FolderOffers>;
  browse(): void;
  repositories(query: string): Promise<RepositoryChoices>;
  scratch(command: string[], current: () => boolean): Promise<void>;
  clone(target: string, command: string[] | null, current: () => boolean): Promise<void>;
  choose(row: PickerRow): void;
  terminal(cwd: string, command: string[]): Promise<void>;
  closed(): void;
}

/** A window's temporary search owns no sessions or terminals. */
export function showPicker(parts: PickerParts) {
  let previous = document.activeElement;
  while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
  const dialog = element("dialog", { className: "command-picker", ariaLabel: "Command picker" });
  const resultsId = `picker-${crypto.randomUUID()}`;
  const input = element("input", {
    className: "picker-input",
    type: "search",
    role: "combobox",
    ariaLabel: "Find a session or folder",
    placeholder: "Find a session or folder…",
    spellcheck: false,
    autocomplete: "off",
    ariaAutoComplete: "list",
    ariaExpanded: "true",
  });
  input.setAttribute("aria-controls", resultsId);
  const closeButton = element(
    "button",
    { type: "button", className: "icon-button", ariaLabel: "Close picker", title: "Escape" },
    icon("x", 16),
  );
  const list = element("div", {
    id: resultsId,
    className: "picker-results",
    role: "listbox",
    ariaLabel: "Matches",
  });
  const count = element("span", { className: "picker-count", role: "status" });
  const message = element("p", { className: "picker-message", role: "status" });
  const help = element(
    "footer",
    { className: "picker-help" },
    count,
    element("span", {}, element("kbd", {}, "Enter"), " Open"),
    element("span", {}, element("kbd", {}, "Ctrl+s"), " Shell"),
    element("span", {}, element("kbd", {}, "Ctrl+e"), " Neovim"),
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
  dialog.append(
    element("header", { className: "picker-search" }, icon("search", 18), input, closeButton),
    list,
    message,
    help,
  );
  let closed = false;
  let busy = false;
  let loading = true;
  let problem = "";
  let truncated = false;
  let folders: readonly string[] = [];
  let offered: RepositoryChoices = { handled: false, choices: [], truncated: false };
  let pending: string[] | null | undefined;
  let searches = 0;
  let searching = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let rows: PickerRow[] = [];
  let selected = 0;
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
      input.value = row.query;
      lookup();
      input.focus();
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
    if (!row || row.kind === "query" || busy) return;
    busy = true;
    problem = "";
    draw();
    try {
      if (row.kind === "scratch") await parts.scratch(command ?? [], () => !closed);
      else if (row.kind === "clone") await parts.clone(row.target, command, () => !closed);
      else await parts.terminal(row.cwd, command ?? []);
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
  const highlight = (scroll = false) => {
    const buttons = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    buttons.forEach((button, index) => {
      button.setAttribute("aria-selected", String(index === selected));
    });
    const active = buttons[selected];
    if (active) {
      input.setAttribute("aria-activedescendant", active.id);
      if (scroll) active.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const draw = (reset = false) => {
    if (closed) return;
    const key = reset ? undefined : rows[selected]?.key;
    const matched = pickerRows(parts.sessions(), folders, input.value, offered);
    rows = matched.slice(0, 100);
    selected = Math.max(
      0,
      rows.findIndex((row) => row.key === key),
    );
    list.replaceChildren();
    let group = "";
    rows.forEach((row, index) => {
      const section =
        row.kind === "scratch"
          ? "New session"
          : row.waiting
            ? "Waiting"
            : row.kind === "session"
              ? "Sessions"
              : row.kind === "clone"
                ? "Clone"
                : row.kind === "query"
                  ? "More places"
                  : "Folders";
      if (section !== group) {
        group = section;
        list.append(element("div", { className: "picker-group", role: "presentation" }, section));
      }
      const option = element(
        "button",
        {
          type: "button",
          role: "option",
          className: `picker-option${row.waiting ? " waiting" : ""}`,
          id: `${resultsId}-${index}`,
          tabIndex: -1,
          disabled: busy,
        },
        icon(row.waiting ? "bell" : row.kind === "session" ? "circle" : "folder", 16),
        element(
          "span",
          { className: "picker-copy" },
          element("span", { className: "picker-name" }, row.title),
          element("span", { className: "picker-detail" }, row.detail),
        ),
      );
      option.querySelector(".icon")?.classList.add("picker-symbol");
      option.dataset.key = row.key;
      option.addEventListener("pointermove", () => {
        pending = undefined;
        selected = index;
        highlight();
      });
      option.addEventListener("click", () => {
        if (!busy) choose(row);
      });
      list.append(option);
    });
    if (rows.length === 0)
      list.append(
        element(
          "p",
          { className: "picker-empty" },
          input.value.includes("@")
            ? "No matching sessions. Try @waiting, @running or @idle."
            : "No matches. Try part of a session name or folder path.",
        ),
      );
    count.textContent =
      matched.length > rows.length
        ? `${rows.length} of ${matched.length} matches`
        : `${rows.length} ${rows.length === 1 ? "match" : "matches"}`;
    message.textContent = busy
      ? "Opening terminal…"
      : problem ||
        offered.problem ||
        (loading
          ? "Reading work folders…"
          : searching
            ? "Searching repositories…"
            : offered.truncated
              ? "More repositories may match. Keep typing to narrow them."
              : truncated && !offered.handled
                ? "Some work folders are omitted. Browse folders to reach them."
                : "Filter sessions with @waiting, @running or @idle");
    message.classList.toggle("problem", (problem || offered.problem || "") !== "");
    input.disabled = busy;
    browse.disabled = busy;
    list.setAttribute("aria-busy", String(loading || searching));
    highlight();
  };
  const lookup = () => {
    offered = { handled: false, choices: [], truncated: false };
    pending = undefined;
    problem = "";
    const search = ++searches;
    clearTimeout(searchTimer);
    const typed = input.value;
    searching = repositoryQuery(typed);
    draw(true);
    if (!searching) return;
    searchTimer = setTimeout(() => {
      void parts
        .repositories(typed)
        .then((found) => {
          if (closed || search !== searches) return;
          offered = found;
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
          if (pending !== undefined) {
            const command = pending;
            pending = undefined;
            const row = rows[selected];
            if (row) {
              if (command === null) choose(row);
              else void openTerminal(row, command);
            }
          }
        });
    }, 150);
  };
  input.addEventListener("input", lookup);
  closeButton.addEventListener("click", () => close());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const key = keyName(event, /Mac|iPhone|iPad/.test(navigator.userAgent));
    if (event.key === "Escape" || key === "Mod+p") {
      event.preventDefault();
      close();
      return;
    }
    if (busy) return;
    if (event.key !== "Enter") pending = undefined;
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      ["s", "e"].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      const command = event.key.toLowerCase() === "e" ? ["nvim"] : [];
      if (searching && input.value.trim()) pending = command;
      else void openTerminal(rows[selected], command);
      return;
    }
    const step =
      event.key === "ArrowDown" || key === "Ctrl+n"
        ? 1
        : event.key === "ArrowUp" || key === "Ctrl+p"
          ? -1
          : 0;
    if (step) {
      pending = undefined;
      event.preventDefault();
      if (rows.length) selected = (selected + step + rows.length) % rows.length;
      highlight(true);
      input.focus();
    } else if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (searching && input.value.trim()) {
        pending = null;
        return;
      }
      const row = rows[selected];
      if (row) choose(row);
    }
  });
  document.body.append(dialog);
  draw(true);
  dialog.showModal();
  input.focus();
  lookup();
  void parts
    .folders()
    .then((offered) => {
      folders = offered.paths;
      truncated = offered.truncated;
    })
    .catch((error) => {
      problem = error instanceof Error ? error.message : String(error);
    })
    .finally(() => {
      loading = false;
      if (!closed) draw();
    });
  return { close, update: () => draw() };
}
