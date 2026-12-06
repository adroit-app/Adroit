// The meters extensions add about the machine, under the sessions' tree:
// each a title, what it says, and how full it is.

import { element } from "./dom.ts";
import type { Added } from "./work.ts";

export interface Meters {
  element: HTMLElement;
  /** Draws the meters in `added`; hidden while there are none. */
  update(added: readonly Added[]): void;
}

export function meters(): Meters {
  const panel = element("section", { className: "meters", ariaLabel: "Machine" });
  panel.hidden = true;
  return {
    element: panel,
    update(added) {
      const rows = added.flatMap((one) =>
        one.contributions.flatMap((contribution) =>
          contribution.kind === "status" ? [meter(one.extension, contribution)] : [],
        ),
      );
      panel.replaceChildren(...rows);
      panel.hidden = rows.length === 0;
    },
  };
}

type Status = Extract<Added["contributions"][number], { kind: "status" }>;

function meter(extension: string, status: Status): HTMLElement {
  const row = element(
    "div",
    { className: `meter ${status.tone ?? ""}`.trim(), title: `${extension}: ${status.id}` },
    element("span", { className: "meter-title" }, status.title ?? status.id),
    element("span", { className: "meter-text" }, status.text),
  );
  if (status.level !== undefined) {
    const bar = element("span", { className: "meter-bar" });
    bar.style.setProperty("--level", String(Math.min(1, Math.max(0, status.level))));
    row.append(bar);
  }
  return row;
}
