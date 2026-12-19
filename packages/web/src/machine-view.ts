// What extensions add about the machine, drawn in the details as Adroit
// draws it: the meters at the foot, whatever is described, and the commands
// and sections above them while nothing is; and the program the machine runs, with its
// restart.

import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { type AskServer, serverStanding } from "./server.ts";
import type { Shell } from "./shell.ts";
import type { Added } from "./work.ts";

export function machineView(
  frame: Shell,
  name: string,
  run: RunCommand,
  show: ShowView,
  /** Restarts the machine's server, after asking. */
  restartServer: () => void,
): {
  update(added: readonly Added[]): void;
  linked(ask: AskServer | undefined): void;
  /** Shows it, while the window is on its machine, or hides it. */
  shown(on: boolean): void;
  rename(name: string): void;
  remove(): void;
} {
  const meters = addedView(name, run, show, ["status"]);
  const sections = addedView(name, run, show, ["command", "details"]);
  const program = element("span", { className: "machine-program" });
  const restart = element(
    "button",
    { type: "button", className: "settings-button", hidden: true },
    "Restart…",
  );
  const server = element("div", { className: "machine-server" }, program, restart);
  let ask: AskServer | undefined;
  restart.addEventListener("click", restartServer);
  const title = element("span", {}, name);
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
    rename(next) {
      title.textContent = next;
    },
    remove() {
      idle.remove();
      foot.remove();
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
      if (!next) return;
      void next({ op: "about" })
        .then((reply) => {
          if (ask !== next || reply.op !== "about") return;
          program.textContent = serverStanding(reply);
          restart.hidden = false;
        })
        .catch(() => {});
    },
  };
}
