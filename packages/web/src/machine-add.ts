// Adding another machine to the window or an environment to a machine,
// renaming one and removing one, and what else is asked of a machine before
// it is done, each in a dialog over the page.

import { generateCode } from "@next-adroit/link";
import { answerByKeys } from "./answer-keys.ts";
import { element } from "./dom.ts";
import { addable, idFor } from "./environments.ts";
import { icon } from "./icons.ts";
import { type Action, type Area, Keys, keyName } from "./keys.ts";
import type { Machine } from "./machines.ts";
import {
  followMachines,
  type ListedMachine,
  type MachinesHere,
  type NearbyMachine,
  standingOf,
} from "./machines-here.ts";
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

/** What is below the tree: adding to it an environment, or a machine. */
export function addPrompts(adds: { environment(): void; machine(): void }): HTMLElement {
  const prompt = (label: string, add: () => void) => {
    const button = element(
      "button",
      { type: "button", className: "sidebar-add" },
      icon("plus", 13),
      element("span", {}, label),
    );
    button.addEventListener("click", add);
    return button;
  };
  return element(
    "div",
    { className: "sidebar-foot" },
    prompt("Add environment…", adds.environment),
    prompt("Add machine…", adds.machine),
  );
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

/** Asks for a machine and pairs with it, `found` at once where it was chosen already. */
export function machineDialog(
  adding: MachineAdding,
  here: Pick<MachinesHere, "list" | "watch" | "nearby">,
  found?: NearbyMachine,
): void {
  const address = element("input", {
    type: "text",
    className: "field-input",
    placeholder: adding.asks.example,
    autofocus: true,
    spellcheck: false,
  });
  const nearby = element("div", { className: "dialog-choices" });
  const told = element("div", { className: "dialog-told" });
  const go = element("button", { type: "submit", className: "view-action" }, "Pair");
  const cancel = element("button", { type: "button", className: "view-close" }, "Cancel");
  const form = element(
    "form",
    { method: "dialog", className: "dialog-form" },
    ...(here.nearby ? [dialogPart("On this network", nearby)] : []),
    dialogField("Address", address, adding.asks.hint),
    told,
    element("div", { className: "view-buttons" }, go, cancel),
  );
  const shown = dialog("Add machine", form);
  let pairing = false;
  const hold = (held: boolean) => {
    pairing = held;
    address.disabled = go.disabled = held;
    for (const one of nearby.querySelectorAll("button")) one.disabled = held;
  };
  cancel.addEventListener("click", () => shown.close());
  // However it closes, Escape included, it withdraws the request.
  shown.addEventListener("close", () => {
    pairing = false;
  });
  const pair = (named: Pick<Machine, "address" | "name">) => {
    const code = generateCode();
    hold(true);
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
        hold(false);
        told.replaceChildren(
          element("p", { className: "problem" }, `Could not pair: ${String(error)}`),
        );
      }
    })();
  };
  const choose = (one: NearbyMachine) => {
    address.value = one.address;
    pair({ address: one.address, name: one.name });
  };
  if (here.nearby)
    followMachines(here, nearby, (_listed, heard, problem) => {
      nearby.replaceChildren(
        ...(heard.length > 0
          ? heard.map((one) => {
              const pick = element(
                "button",
                { type: "button", className: "dialog-choice", disabled: pairing },
                icon("device-desktop", 14),
                element("span", { className: "dialog-choice-name" }, one.name),
                element("span", { className: "dialog-choice-note" }, one.address),
              );
              pick.addEventListener("click", () => choose(one));
              return pick;
            })
          : [
              element(
                "span",
                { className: "dialog-hint", role: "status" },
                problem
                  ? `Machines cannot be looked for: ${problem}`
                  : "No other machine running Adroit is heard yet.",
              ),
            ]),
      );
    });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pairing) return;
    const named = adding.read(address.value);
    if (named === undefined) {
      told.replaceChildren(element("p", { className: "problem" }, adding.asks.wrong));
      return;
    }
    pair(named);
  });
  if (found) choose(found);
}

/** A part of a dialog that is no one field, under its `label`. */
function dialogPart(label: string, ...body: HTMLElement[]): HTMLElement {
  return element(
    "div",
    { className: "dialog-field", role: "group", ariaLabel: label },
    element("span", { className: "dialog-label" }, label),
    ...body,
  );
}

/**
 * Asks for an environment to add to the tree: the machine it is on, one there
 * already that the tree leaves out, or the name of a new one. `added` is told
 * of one made.
 */
export function environmentDialog(
  here: MachinesHere,
  /** The machine chosen first. */
  first: string,
  added: (server: string, id: string) => void,
): void {
  let chosen = first;
  let listed: ListedMachine[] = [];
  const machines = element("div", { className: "dialog-choices" });
  const held = element("div", { className: "dialog-choices" });
  const heldPart = dialogPart("Already there", held);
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
    dialogPart("Machine", machines),
    heldPart,
    dialogField("New environment", name),
    dialogField("ID", id, "Names the folder of its settings, and cannot be changed later."),
    told,
    element("div", { className: "view-buttons" }, go, cancel),
  );
  const shown = dialog("Add environment", form);
  const machine = () => listed.find((one) => one.server === chosen);
  const problem = (reason: string) =>
    told.replaceChildren(element("p", { className: "problem", role: "alert" }, reason));
  let adding = false;
  const choose = (server: string) => {
    chosen = server;
    told.replaceChildren();
    drawChosen();
  };
  const drawChosen = () => {
    const one = machine();
    for (const input of machines.querySelectorAll("input")) input.checked = input.value === chosen;
    go.disabled = adding || one === undefined || one.unlinked !== undefined;
    heldPart.hidden = one === undefined;
    held.replaceChildren(
      ...(one?.environments ?? []).map((environment) => {
        const text = [
          icon("folder", 14),
          element("span", { className: "dialog-choice-name" }, environment.name),
        ];
        if (environment.shown)
          return element(
            "div",
            { className: "dialog-choice" },
            ...text,
            element("span", { className: "dialog-choice-note" }, "In the tree"),
          );
        const show = element(
          "button",
          { type: "button", className: "dialog-choice" },
          ...text,
          element("span", { className: "dialog-choice-act" }, "Add to the tree"),
        );
        show.addEventListener("click", () => {
          here.showEnvironment(chosen, environment.id, true);
          shown.close();
        });
        return show;
      }),
    );
  };
  const row = (one: ListedMachine) => {
    const pick = element("input", { type: "radio", name: "machine", value: one.server });
    pick.disabled = one.unlinked !== undefined;
    pick.addEventListener("change", () => choose(one.server));
    return element(
      "label",
      { className: `dialog-choice${pick.disabled ? " off" : ""}` },
      pick,
      element("span", { className: "dialog-choice-name" }, one.name),
      element("span", { className: "dialog-choice-note", title: standingOf(one) }, standingOf(one)),
    );
  };
  const another = (label: string, note: string, found?: NearbyMachine) => {
    const pick = element(
      "button",
      { type: "button", className: "dialog-choice" },
      icon(found ? "link" : "plus", 14),
      element("span", { className: "dialog-choice-name" }, label),
      element("span", { className: "dialog-choice-note" }, note),
    );
    pick.addEventListener("click", () => here.addMachine(found, choose));
    return pick;
  };
  followMachines(here, form, (every, nearby) => {
    listed = every;
    machines.replaceChildren(
      ...every.map(row),
      ...nearby.map((one) => another(one.name, "On this network · Pair…", one)),
      another("Add machine…", ""),
    );
    drawChosen();
  });
  let typed = false;
  id.addEventListener("input", () => {
    typed = id.value !== "";
  });
  name.addEventListener("input", () => {
    if (!typed) id.value = idFor(name.value);
  });
  cancel.addEventListener("click", () => shown.close());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const one = machine();
    if (!one || adding) return;
    const wanted = id.value.trim();
    const refused = addable(
      wanted,
      one.environments.map((environment) => environment.id),
    );
    if (refused !== undefined) {
      problem(refused);
      return;
    }
    adding = go.disabled = true;
    void here.makeEnvironment(one.server, wanted, name.value.trim() || wanted).then((reason) => {
      adding = go.disabled = false;
      if (reason !== undefined) {
        problem(reason);
        return;
      }
      shown.close();
      added(one.server, wanted);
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

let asking: HTMLDialogElement | undefined;
const waiting: (() => void)[] = [];

/**
 * Asks, in the words `asked` gives, whether to do what `done` does; Cancel is
 * chosen first. The keys that run the action of `again` in its area, as those
 * that asked did, say yes as well. One question is asked at a time, so that a
 * key answers only the one read: another waits until it is answered.
 */
export function askDialog(
  asked: Asked,
  done: () => void,
  again?: { action: Action; area: Area },
): void {
  if (asking?.open && asking.isConnected) {
    waiting.push(() => askDialog(asked, done, again));
    return;
  }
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
  const answered = new AbortController();
  asking = shown;
  shown.addEventListener("close", () => {
    answered.abort();
    waiting.shift()?.();
  });
  if (again !== undefined) {
    const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
    const keys = new Keys();
    document.addEventListener(
      "keydown",
      (event) => {
        const name = keyName(event, mac, keys.prefixed);
        if (event.repeat || name === undefined) return;
        const begun = keys.pending !== undefined && event.key !== "Escape";
        const pressed = keys.press(name, again.area);
        const agreed = pressed.run === again.action;
        if (!agreed && !begun && pressed.pending === undefined) return;
        event.preventDefault();
        // A letter within a sequence is not the answer the button names.
        event.stopImmediatePropagation();
        if (agreed) go.click();
      },
      { capture: true, signal: answered.signal },
    );
  }
  answerByKeys(document, go, cancel, answered.signal);
  // The close event comes in a later task: until then this question's keys
  // would answer another asked meanwhile.
  const close = () => {
    answered.abort();
    shown.close();
  };
  cancel.addEventListener("click", close);
  go.addEventListener("click", () => {
    close();
    done();
  });
}
