// The machines removed from this browser's list, each restorable as it was:
// a removed machine still admits the browser, so listing it again is all a
// restore takes, as Adroit's Removed environments page does.

import type { DeviceStorage } from "./device.ts";
import { element } from "./dom.ts";
import { loadRemoved, restoreMachine } from "./machines.ts";
import { action, settingGroup, settingRow, settingsNote } from "./settings-form.ts";

export function removedPage(storage: DeviceStorage, restored: () => void): HTMLElement {
  const body = element("div", { className: "settings-general" });
  const draw = () => {
    const removed = loadRemoved(storage);
    if (removed.length === 0) {
      body.replaceChildren(settingsNote("No machine was removed."));
      return;
    }
    body.replaceChildren(
      settingGroup(
        undefined,
        ...removed.map((machine) =>
          settingRow(
            { label: machine.name, hint: machine.address },
            action("restore", "Restore", () => {
              restoreMachine(storage, machine.server);
              draw();
              restored();
            }),
          ),
        ),
      ),
    );
  };
  draw();
  return body;
}
