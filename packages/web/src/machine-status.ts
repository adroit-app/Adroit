// The machine's resource meters, wherever the session's layout places them.
import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { metersOf } from "./panel.ts";
import { addedAbout, type WorkWatch } from "./work.ts";

/** The machine's meters: of those the settings name, the ones in `shows`, and every other. */
export function machineStatus(
  shows: readonly string[],
  open: () => WorkWatch,
  run: RunCommand,
  show: ShowView,
): DetailView & { close(): void } {
  const named = metersOf("machine").map((one) => one.id);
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
      work.watch((seen) =>
        added.update(
          addedAbout(seen, { kind: "machine" }).map((one) => ({
            ...one,
            contributions: one.contributions.filter(
              (it) => it.kind !== "status" || shows.includes(it.id) || !named.includes(it.id),
            ),
          })),
        ),
      );
      work.look({ subjects: [{ kind: "machine" }], client: "web" });
    },
    hide,
    close: hide,
  };
}
