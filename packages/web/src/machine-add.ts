// Adding another machine to the window, renaming one and removing one, and
// what else is asked of a machine before it is done, each in a dialog over
// the page.

import { generateCode, pair } from "@next-adroit/link";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { linkAddress, type Machine } from "./machines.ts";

export interface MachineAdding {
  /** The browser's key, the one it links to every machine with. */
  secret: Uint8Array;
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

function dialog(title: string, ...body: Array<Node | string>): HTMLDialogElement {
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

function addDialog(adding: MachineAdding): void {
  const address = element("input", {
    type: "text",
    className: "field-input",
    placeholder: "https://machine.tailnet.ts.net",
    autofocus: true,
    spellcheck: false,
  });
  const told = element("div", { className: "view-body" });
  const go = element("button", { type: "submit", className: "view-action" }, "Pair");
  const cancel = element("button", { type: "button", className: "view-close" }, "Cancel");
  const form = element(
    "form",
    { method: "dialog" },
    element(
      "label",
      { className: "view-body dialog-field" },
      "The address of the machine's page, which it serves over HTTPS:",
      address,
    ),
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
    const url = linkAddress(address.value);
    if (url === undefined) {
      told.replaceChildren(
        element("p", { className: "problem" }, "Give the HTTPS address of the machine's page."),
      );
      return;
    }
    const code = generateCode();
    pairing = true;
    address.disabled = go.disabled = true;
    told.replaceChildren(
      element("p", {}, "On that machine, run the command below and type this code:"),
      element("p", { className: "code" }, code),
      element("pre", {}, "adroit-next pair"),
    );
    void (async () => {
      const name = navigator.userAgent.includes("iPhone") ? "iPhone" : "browser";
      for (;;) {
        try {
          const server = await pair(url, adding.secret, name, code);
          if (!pairing) return;
          shown.close();
          adding.added({ server, address: url, name: new URL(url).hostname });
          return;
        } catch (error) {
          if (!pairing) return;
          // Asked again until the user pairs on the machine or gives up.
          if (String(error).includes("not accepting pairing")) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            continue;
          }
          pairing = false;
          address.disabled = go.disabled = false;
          told.replaceChildren(
            element("p", { className: "problem" }, `Could not pair: ${String(error)}`),
          );
          return;
        }
      }
    })();
  });
}

/** Asks for a new name for the machine called `name`. */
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
    { method: "dialog" },
    element("label", { className: "view-body dialog-field" }, "What this window calls it:", field),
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
  cancel.addEventListener("click", () => shown.close());
  go.addEventListener("click", () => {
    shown.close();
    done();
  });
}
