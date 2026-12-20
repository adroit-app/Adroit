// The Machines page: every machine this window lists, whether it is linked,
// and which of its environments the tree shows, with the machines heard on
// the network that could be added.

import { element } from "./dom.ts";
import { DEFAULT } from "./environments.ts";
import {
  followMachines,
  type ListedMachine,
  type MachinesHere,
  type NearbyMachine,
  standingOf,
} from "./machines-here.ts";
import { action, settingGroup, settingRow, settingsNote, toggle } from "./settings-form.ts";

export function machinesPage(here: MachinesHere): HTMLElement {
  const body = element("div", { className: "settings-general" });
  const machine = (one: ListedMachine): HTMLElement =>
    settingGroup(
      one.name,
      settingRow(
        { label: one.home ? "This machine" : "Machine", hint: standingOf(one) },
        ...(one.home
          ? []
          : [
              action("pencil", "Rename…", () => here.rename(one.server)),
              action("trash", "Remove…", () => here.remove(one.server)),
            ]),
      ),
      ...one.environments.map((environment) => {
        const hint =
          environment.problem ??
          (environment.id === DEFAULT ? "Always in the tree." : "Whether the tree lists it here.");
        const shown = toggle(environment.shown, (on) =>
          here.showEnvironment(one.server, environment.id, on),
        );
        shown.disabled = environment.id === DEFAULT;
        shown.ariaLabel = `Show ${environment.name} of ${one.name} in the tree`;
        return settingRow({ label: environment.name, hint }, shown);
      }),
      settingRow(
        { label: "Another environment", hint: "Sessions, terminals and settings of its own." },
        addEnvironment(one, here),
      ),
    );
  followMachines(here, body, (listed, nearby, problem) => {
    body.replaceChildren(
      settingsNote("The machines this window lists, and what the tree shows of each."),
      ...listed.map(machine),
      settingGroup(
        "Add machine",
        ...nearby.map((one) => nearbyRow(one, here)),
        ...(here.nearby && nearby.length === 0
          ? [
              settingRow({
                label: "On this network",
                hint: problem
                  ? `Machines cannot be looked for: ${problem}`
                  : "No other machine running Adroit is heard yet.",
              }),
            ]
          : []),
        settingRow(
          { label: "By its address", hint: "One this window can reach, and that you can allow." },
          action("plus", "Add machine…", () => here.addMachine()),
        ),
      ),
    );
  });
  return body;
}

function addEnvironment(machine: ListedMachine, here: MachinesHere): HTMLButtonElement {
  const add = action("plus", "Add environment…", () => here.addEnvironment(machine.server));
  add.disabled = machine.unlinked !== undefined;
  return add;
}

function nearbyRow(found: NearbyMachine, here: MachinesHere): HTMLElement {
  return settingRow(
    { label: found.name, hint: `On this network · ${found.address}` },
    action("link", "Pair…", () => here.addMachine(found)),
  );
}
