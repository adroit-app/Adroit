// The folder chooser: the picker over a machine's folders alone, answering
// with the one chosen.

import { element } from "./dom.ts";
import {
  aboveTyped,
  type FolderChoice,
  type FolderPlace,
  folderChoices,
  goingInto,
} from "./folder-choices.ts";
import type { FilePlaces, ListFolder } from "./folders.ts";
import { icon } from "./icons.ts";
import { wordsOf } from "./match.ts";
import type { PickerListed } from "./picker.ts";
import { pickerFrame, pickerKey } from "./picker-frame.ts";
import { completing, isPath } from "./start-folders.ts";

/** Where the chooser finds folders. */
export interface FolderSources {
  sessions: FolderPlace["sessions"];
  places(): Promise<Pick<FilePlaces, "roots" | "folders" | "repositories" | "truncated">>;
  /** Lists a folder of the machine, or its user's home folder for null. */
  list: ListFolder;
}

const LISTED = 100;

const told = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Asks the user for `title`, a folder on the machine, starting from `from`; null when they cancel. */
export function chooseFolder(
  sources: FolderSources,
  from: string,
  title: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const { dialog, input, list, closeButton, message, highlight, option } = pickerFrame(
      title,
      title,
      `${title}…`,
    );
    const upButton = element(
      "button",
      {
        type: "button",
        className: "icon-button",
        ariaLabel: "Look in the folder above",
        title: "Shift+Tab",
        tabIndex: -1,
      },
      icon("arrow-up", 16),
    );
    closeButton.before(upButton);
    const count = element("span", { className: "picker-count", role: "status" });
    const upHelp = element("span", {}, element("kbd", {}, "Shift+Tab"), " Up");
    dialog.append(
      element(
        "footer",
        { className: "picker-help" },
        count,
        element("span", {}, element("kbd", {}, "Enter"), " Choose"),
        element("span", {}, element("kbd", {}, "Tab"), " Look inside"),
        upHelp,
      ),
    );

    const place: FolderPlace = {
      sessions: sources.sessions,
      roots: [],
      folders: [],
      repositories: [],
      home: null,
    };
    let closed = false;
    let loading = true;
    let truncated = false;
    let loadProblem = "";
    let listed: (PickerListed & { truncated: boolean }) | undefined;
    let listProblem = "";
    // The folder whose listing is shown or asked for, so that typing on in it asks nothing.
    let asked: string | undefined;
    let listing = false;
    let choices: FolderChoice[] = [];
    let selected = 0;
    // The folder the user stands on, which stays selected as more is found.
    let standing: string | undefined;
    let pending: ((choice: FolderChoice) => void) | undefined;
    const written = from.trim();
    // A name only partly written is no folder to look in, but may begin one.
    let opening = isPath(written) ? written.replace(/\/*$/, "/") : written;

    const done = (chosen: string | null) => {
      if (closed) return;
      closed = true;
      dialog.close();
      dialog.remove();
      resolve(chosen);
    };
    const choose = ({ folder }: FolderChoice) => done(folder);
    const enter = ({ folder }: FolderChoice) => type(goingInto(folder, place.home));
    const up = () => {
      const above = aboveTyped(input.value, place.home, listed);
      if (above === null) return;
      const left = listed?.folder ?? completing(input.value, place.home)?.folder;
      type(goingInto(above, place.home));
      standing = left;
      draw();
    };
    const type = (text: string) => {
      input.value = text;
      lookup();
      input.focus();
    };
    const status = () => {
      const path = isPath(input.value);
      if (path && listProblem) return listProblem;
      if (loadProblem) return loadProblem;
      if (path && listing) return "Reading the folder…";
      if (loading) return "Reading folders…";
      if (path ? listed?.truncated : truncated)
        return "Some folders are left out. Type a path from / or ~ to reach them.";
      return "Type part of a name, or a path from / or ~";
    };
    const draw = () => {
      if (closed) return;
      const found = folderChoices(place, input.value, listed);
      const words = isPath(input.value) ? [] : wordsOf(input.value);
      choices = found.slice(0, LISTED);
      const kept = choices.findIndex(({ folder }) => folder === standing);
      selected = Math.max(0, kept);
      const scrolled = list.scrollTop;
      list.replaceChildren(
        ...choices.map((choice, index) => {
          const made = option(choice.row, index, "folder", choice.kind, words);
          made.addEventListener("click", () => choose(choice));
          const into = element(
            "button",
            {
              type: "button",
              className: "icon-button",
              ariaLabel: `Look inside ${choice.row.title}`,
              title: "Tab",
              tabIndex: -1,
            },
            icon("chevron-right", 16),
          );
          into.addEventListener("click", () => enter(choice));
          if (choice.kind === "This folder") into.style.visibility = "hidden";
          const row = element("div", { className: "picker-row", role: "presentation" }, made, into);
          row.addEventListener("pointermove", () => {
            pending = undefined;
            standing = choice.folder;
            selected = index;
            highlight(selected);
          });
          return row;
        }),
      );
      if (choices.length === 0)
        list.append(
          element(
            "p",
            { className: "picker-empty" },
            listing || loading
              ? "Looking…"
              : "No folders match. Try part of a name, or a path from / or ~.",
          ),
        );
      count.textContent =
        found.length > choices.length
          ? `${choices.length} of ${found.length} folders`
          : `${choices.length} ${choices.length === 1 ? "folder" : "folders"}`;
      message.textContent = status();
      message.classList.toggle(
        "problem",
        loadProblem !== "" || (isPath(input.value) && listProblem !== ""),
      );
      upButton.hidden = aboveTyped(input.value, place.home, listed) === null;
      upHelp.hidden = upButton.hidden;
      list.setAttribute("aria-busy", String(loading || listing));
      list.scrollTop = scrolled;
      highlight(selected, kept >= 0);
    };
    /** Whether what is selected is known only once the machine has answered. */
    const awaiting = () =>
      isPath(input.value)
        ? listing || (loading && place.home === null && input.value.trim().startsWith("~"))
        : input.value.trim() !== "" && loading && choices.length === 0;
    const act = (does: (choice: FolderChoice) => void) => {
      if (awaiting()) {
        pending = does;
        return;
      }
      pending = undefined;
      const choice = choices[selected];
      if (choice) does(choice);
    };
    const settle = () => {
      if (!closed && pending) act(pending);
    };
    /** Lists the folder the path typed leads to, unless it is the one listed already. */
    const follow = () => {
      const typed = input.value.trim();
      const at = completing(typed === "~" ? "~/" : typed, place.home);
      const hidden = at?.prefix.startsWith(".") ?? false;
      const wanted = at === null ? undefined : JSON.stringify([at.folder, hidden]);
      if (wanted === asked) return;
      asked = wanted;
      listed = undefined;
      listProblem = "";
      listing = at !== null;
      if (at === null) return;
      const current = () => !closed && asked === wanted;
      void sources
        .list(at.folder, hidden)
        .then((reply) => {
          if (!current()) return;
          if (reply.op === "listed")
            listed = { folder: reply.path, entries: reply.entries, truncated: reply.truncated };
          else
            listProblem =
              reply.op === "refused" ? reply.reason : "The machine did not list the folder";
        })
        .catch((error: unknown) => {
          if (current()) listProblem = told(error);
        })
        .finally(() => {
          if (!current()) return;
          listing = false;
          if (listProblem && opening !== written && input.value === opening) {
            opening = written;
            type(written);
            input.select();
            return;
          }
          draw();
          settle();
        });
    };
    const lookup = () => {
      standing = undefined;
      pending = undefined;
      list.scrollTop = 0;
      follow();
      draw();
    };

    input.addEventListener("input", lookup);
    upButton.addEventListener("click", up);
    closeButton.addEventListener("click", () => done(null));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      done(null);
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      const pressed = pickerKey(event);
      if (pressed === "close") {
        event.preventDefault();
        done(null);
      } else if (pressed) {
        event.preventDefault();
        pending = undefined;
        if (choices.length) selected = (selected + pressed + choices.length) % choices.length;
        standing = choices[selected]?.folder;
        highlight(selected, true);
        input.focus();
      } else if (event.target === input && event.key === "Enter") {
        event.preventDefault();
        act(choose);
      } else if (event.target === input && event.key === "Tab") {
        if (event.shiftKey ? upButton.hidden : choices.length === 0 && !awaiting()) return;
        event.preventDefault();
        if (event.shiftKey) up();
        else act(enter);
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    type(opening);
    input.select();

    const home = sources.list(null, false).then(
      (reply) => {
        if (reply.op === "listed") place.home = reply.path;
      },
      (error: unknown) => console.debug("The home folder is not known", error),
    );
    const places = sources.places().then(
      (offered) => {
        place.roots = offered.roots;
        place.folders = offered.folders;
        place.repositories = offered.repositories;
        truncated = offered.truncated;
      },
      (error: unknown) => {
        loadProblem = told(error);
      },
    );
    const arrived = () => {
      if (closed) return;
      follow();
      draw();
      settle();
    };
    void home.then(arrived);
    void places.then(arrived);
    void Promise.all([home, places]).then(() => {
      loading = false;
      arrived();
    });
  });
}
