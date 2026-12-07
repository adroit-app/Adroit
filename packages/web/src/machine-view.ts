// What extensions add about the machine, drawn in the details as Adroit
// draws it: the meters at the foot, whatever is described, and the sections
// above them while nothing is.

import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import type { Shell } from "./shell.ts";
import type { Added } from "./work.ts";

export function machineView(
  frame: Shell,
  machine: string,
  run: RunCommand,
  show: ShowView,
): { update(added: readonly Added[]): void } {
  const meters = addedView(machine, run, show, false, ["status", "command"]);
  const sections = addedView(machine, run, show, true, ["details"]);
  frame.detailsFoot.append(meters.element);
  frame.detailsIdle.append(
    element("div", { className: "details-title" }, icon("device-desktop", 14), machine),
    sections.element,
  );
  return {
    update(added) {
      meters.update(added);
      sections.update(added);
    },
  };
}
