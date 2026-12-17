// The machine's resource meters, wherever the session's layout places them.
import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { addedAbout, type WorkWatch } from "./work.ts";

export function machineStatus(
  open: () => WorkWatch,
  run: RunCommand,
  show: ShowView,
): DetailView & { close(): void } {
  const added = addedView("Machine", run, show, ["status"]);
  const view = element("div", { className: "details-machine", hidden: true }, added.element);
  let work: WorkWatch | undefined;
  const hide = () => {
    view.hidden = true;
    work?.close();
    work = undefined;
  };
  return {
    element: view,
    show() {
      view.hidden = false;
      if (work) return;
      work = open();
      work.watch((seen) => added.update(addedAbout(seen, { kind: "machine" })));
      work.look({ subjects: [{ kind: "machine" }], client: "web" });
    },
    hide,
    close: hide,
  };
}
