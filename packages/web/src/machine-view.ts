// What extensions add about the machine, drawn in the details as Adroit
// draws it: the meters at the foot, whatever is described, and the commands
// and sections above them while nothing is; and the program the machine runs, with its
// restart when its service starts it again.

import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { type AskServer, restartServer, serverStanding } from "./server.ts";
import type { Shell } from "./shell.ts";
import type { Added } from "./work.ts";

export function machineView(
  frame: Shell,
  machine: string,
  run: RunCommand,
  show: ShowView,
): {
  update(added: readonly Added[]): void;
  linked(ask: AskServer | undefined): void;
  /** Shows it, while the window is on its machine, or hides it. */
  shown(on: boolean): void;
  rename(name: string): void;
} {
  const meters = addedView(machine, run, show, false, ["status"]);
  const sections = addedView(machine, run, show, true, ["command", "details"]);
  const program = element("span", { className: "machine-program" });
  const restart = element(
    "button",
    { type: "button", className: "settings-button", hidden: true },
    "Restart",
  );
  // Asked in place rather than in a browser dialog, which would stop the
  // whole page until answered.
  const go = element("button", { type: "button", className: "settings-button" }, "Restart now");
  const cancel = element("button", { type: "button", className: "settings-button" }, "Cancel");
  const asking = element(
    "div",
    { className: "machine-restart", hidden: true },
    "Sessions and terminals go on; windows link again.",
    go,
    cancel,
  );
  const server = element("div", { className: "machine-server" }, program, restart, asking);
  let ask: AskServer | undefined;
  restart.addEventListener("click", () => {
    asking.hidden = false;
    go.focus();
  });
  cancel.addEventListener("click", () => {
    asking.hidden = true;
  });
  go.addEventListener("click", () => {
    if (!ask) return;
    go.disabled = cancel.disabled = true;
    void restartServer(ask).then((refused) => {
      go.disabled = cancel.disabled = false;
      asking.hidden = true;
      if (refused !== undefined) program.textContent = refused;
    });
  });
  const title = element("span", {}, machine);
  const idle = element(
    "div",
    { className: "machine-details" },
    element("div", { className: "details-title" }, icon("device-desktop", 14), title),
    server,
    sections.element,
  );
  const heading = element(
    "div",
    { className: "details-section", hidden: true },
    element("span", { className: "details-label" }, "Machine"),
  );
  // Its own box: the meters hide and show themselves as they fill and empty.
  const foot = element("div", { className: "machine-meters" }, heading, meters.element);
  frame.detailsFoot.append(foot);
  frame.detailsIdle.append(idle);
  return {
    shown(on) {
      idle.hidden = !on;
      foot.hidden = !on;
    },
    rename(name) {
      title.textContent = name;
    },
    update(added) {
      meters.update(added);
      heading.hidden = meters.element.hidden;
      sections.update(added);
    },
    linked(next) {
      ask = next;
      program.textContent = "";
      restart.hidden = true;
      asking.hidden = true;
      if (!next) return;
      void next({ op: "about" })
        .then((reply) => {
          if (ask !== next || reply.op !== "about") return;
          const standing = serverStanding(reply);
          program.textContent = standing.label;
          restart.hidden = !standing.restart;
        })
        .catch(() => {});
    },
  };
}
