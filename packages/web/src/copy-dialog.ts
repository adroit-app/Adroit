// Asking what becomes of a copy whose file was changed on its machine too.

import type { Settled } from "./carry-back.ts";
import { element } from "./dom.ts";
import type { Copy } from "./editors.ts";
import { dialog } from "./machine-add.ts";
import { baseName } from "./tree-rows.ts";

export function settleCopy(copy: Copy, machine: string): Promise<Settled> {
  return new Promise((resolve) => {
    const choice = (label: string, settled: Settled, className = "view-action danger") => {
      const button = element("button", { type: "button", className }, label);
      button.addEventListener("click", () => {
        resolve(settled);
        shown.close();
      });
      return button;
    };
    const name = baseName(copy.path);
    const shown = dialog(
      `${name} was changed on ${machine}`,
      element(
        "p",
        { className: "view-body" },
        `Something else wrote ${copy.path} since you opened it. Overwriting it loses that change.${
          copy.running ? "" : " What you saved is kept here until you choose."
        }`,
      ),
      element(
        "div",
        { className: "view-buttons" },
        choice("Overwrite it", "overwrite"),
        // While its editor runs, what was typed is still there to be saved again.
        ...(copy.running ? [] : [choice("Discard mine", "discard")]),
        choice("Not now", "later", "view-close"),
      ),
    );
    shown.addEventListener("close", () => resolve("later"));
  });
}
