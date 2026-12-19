// Adding another machine to the window or an environment to a machine,
// renaming one and removing one, and what else is asked of a machine before
// it is done, each in a dialog over the page.

import { generateCode } from "@next-adroit/link";
import { answerByKeys } from "./answer-keys.ts";
import { element } from "./dom.ts";
import { addable, idFor } from "./environments.ts";
import { icon } from "./icons.ts";
import type { Machine } from "./machines.ts";
import { pairingInstructions } from "./pair-screen.ts";
import { pairWhenAccepted } from "./pairing-attempt.ts";

export interface MachineAdding {
  /** What an address looks like here, what it is of, and what to say when one typed is not one. */
  asks: { example: string; hint: string; wrong: string };
  /** The machine the address typed names, if it names one. */
  read(typed: string): Pick<Machine, "address" | "name"> | undefined;
  /** Asks the machine at `address` to pair, and gives its key; `queued` once the code can be typed there. */
  pair(address: string, code: string, queued: () => void): Promise<string>;
  added(machine: Machine): void;
}

/** The button below the tree that adds a machine. */
export function addMachinePrompt(adding: MachineAdding): { element: HTMLElement } {
  const button = element(
    "button",
    { type: "button", className: "sidebar-add-machine" },
    icon("plus", 13),
    element("span", {}, "Add a machine"),
  );
  button.addEventListener("click", () => addDialog(adding));
  return { element: element("div", { className: "sidebar-foot" }, button) };
}

export function dialog(title: string, ...body: Array<Node | string>): HTMLDialogElement {
  const shown = element(
    "dialog",
    { className: "view-dialog", ariaLabel: title },
    element("h2", {}, title),
    ...body,
  );
  shown.addEventListener("close", () => shown.remove());
  document.body.append(shown);
  shown.showModal();
  return shown;
}

/** A field of a dialog under its `label`, with what there is to know of it below. */
function dialogField(label: string, input: HTMLInputElement, hint?: string): HTMLElement {
  return element(
    "label",
    { className: "dialog-field" },
    element("span", { className: "dialog-label" }, label),
    input,
    ...(hint === undefined ? [] : [element("span", { className: "dialog-hint" }, hint)]),
  );
}

function addDialog(adding: MachineAdding): void {
  const address = element("input", {
    type: "text",
    className: "field-input",
    placeholder: adding.asks.example,
    autofocus: true,
    spellcheck: false,
  });
  const told = element("div", { className: "dialog-told" });
  const go = element("button", { type: "submit", className: "view-action" }, "Pair");
  const cancel = element("button", { type: "button", className: "view-close" }, "Cancel");
  const form = element(
    "form",
    { method: "dialog", className: "dialog-form" },
    dialogField("Address", address, adding.asks.hint),
    told,
    element("div", { className: "view-buttons" }, go, cancel),
  );
  const shown = dialog("Add a machine", form);
  let pairing = false;
  cancel.addEventListener("click", () => shown.close());
  // However it closes, Escape included, it withdraws the request.
  shown.addEventListener("close", () => {
    pairing = false;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pairing) return;
    const named = adding.read(address.value);
    if (named === undefined) {
      told.replaceChildren(element("p", { className: "problem" }, adding.asks.wrong));
      return;
    }
    const code = generateCode();
    pairing = true;
    address.disabled = go.disabled = true;
    void (async () => {
      try {
        const server = await pairWhenAccepted(
          (queued) => adding.pair(named.address, code, queued),
          (state) => {
            if (pairing) told.replaceChildren(...pairingInstructions(code, state));
          },
          () => !pairing,
        );
        if (!pairing || server === undefined) return;
        shown.close();
        adding.added({ server, ...named });
      } catch (error) {
        if (!pairing) return;
        pairing = false;
        address.disabled = go.disabled = false;
        told.replaceChildren(
          element("p", { className: "problem" }, `Could not pair: ${String(error)}`),
        );
      }
    })();
  });
}

/** Asks what to call a new environment of `machine`, which has those with the ids `taken`. */
export function environmentDialog(
  machine: string,
  taken: readonly string[],
  /** Resolves with why the machine refused it, if it did. */
  added: (id: string, name: string) => Promise<string | undefined>,
): void {
  const name = element("input", {
    type: "text",
    className: "field-input",
    placeholder: "Work",
    autofocus: true,
  });
  const id = element("input", {
    type: "text",
    className: "field-input",
    placeholder: "work",
    spellcheck: false,
  });
  const told = element("div", { className: "dialog-told" });
  const go = element("button", { type: "submit", className: "view-action" }, "Add");
  const cancel = element("button", { type: "button", className: "view-close" }, "Cancel");
  const form = element(
    "form",
    { method: "dialog", className: "dialog-form" },
    dialogField("Name", name),
    dialogField("ID", id, "Names the folder of its settings, and cannot be changed later."),
    told,
    element("div", { className: "view-buttons" }, go, cancel),
  );
  const shown = dialog(`Add an environment to ${machine}`, form);
  const problem = (reason: string) =>
    told.replaceChildren(element("p", { className: "problem", role: "alert" }, reason));
  let chosen = false;
  id.addEventListener("input", () => {
    chosen = id.value !== "";
  });
  name.addEventListener("input", () => {
    if (!chosen) id.value = idFor(name.value);
  });
  cancel.addEventListener("click", () => shown.close());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const wanted = id.value.trim();
    const refused = addable(wanted, taken);
    if (refused !== undefined) {
      problem(refused);
      return;
    }
    go.disabled = true;
    void added(wanted, name.value.trim() || wanted).then((reason) => {
      go.disabled = false;
      if (reason === undefined) shown.close();
      else problem(reason);
    });
  });
}

/** What taking an environment out of this browser's windows asks first. */
export function hideAsked(name: string, machine: string): Asked {
  return {
    title: `Remove ${name}`,
    body: `The windows here stop listing this environment of ${machine}. Its sessions and terminals go on there, and the Removed settings list it again.`,
    go: "Remove",
  };
}

/** What deleting an environment asks first. */
export function deleteAsked(name: string, machine: string): Asked {
  return {
    title: `Delete ${name}`,
    body: `The history of its sessions, its correspondence and its settings go from ${machine}, for every window. The agents' own records and the folders worked in stay.`,
    go: "Delete",
    risk: "danger",
  };
}

/** Asks for a new name for what is called `name`. */
export function renameDialog(name: string, renamed: (name: string) => void): void {
  const field = element("input", {
    type: "text",
    className: "field-input",
    value: name,
    autofocus: true,
  });
  const go = element("button", { type: "submit", className: "view-action" }, "Rename");
  const cancel = element("button", { type: "button", className: "view-close" }, "Cancel");
  const form = element(
    "form",
    { method: "dialog", className: "dialog-form" },
    dialogField("Name", field, "What this window calls it."),
    element("div", { className: "view-buttons" }, go, cancel),
  );
  const shown = dialog(`Rename ${name}`, form);
  cancel.addEventListener("click", () => shown.close());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const next = field.value.trim();
    if (!next) return;
    shown.close();
    renamed(next);
  });
}

/** Asks whether to take the machine called `name` out of the window. */
export function removeDialog(name: string, removed: () => void): void {
  askDialog(
    {
      title: `Remove ${name}`,
      body: "The window stops listing it. Its sessions and terminals go on there, and pairing again lists it again.",
      go: "Remove",
    },
    removed,
  );
}

/**
 * What a dialog asks before doing something: its words, and what doing it
 * risks, which colours the button that does it.
 */
export interface Asked {
  title: string;
  body: string;
  go: string;
  risk?: "caution" | "danger";
}

/** Asks, in the words `asked` gives, whether to do what `done` does; Cancel is chosen first. */
export function askDialog(asked: Asked, done: () => void): void {
  const go = element(
    "button",
    { type: "button", className: asked.risk ? `view-action ${asked.risk}` : "view-action" },
    asked.go,
  );
  const cancel = element(
    "button",
    { type: "button", className: "view-close", autofocus: true },
    "Cancel",
  );
  const shown = dialog(
    asked.title,
    element("p", { className: "view-body" }, asked.body),
    element("div", { className: "view-buttons" }, go, cancel),
  );
  // A press on the dialog's words takes the focus out of it, so its keys are
  // heard on the document.
  const asking = new AbortController();
  shown.addEventListener("close", () => asking.abort());
  answerByKeys(document, go, cancel, asking.signal);
  cancel.addEventListener("click", () => shown.close());
  go.addEventListener("click", () => {
    shown.close();
    done();
  });
}
