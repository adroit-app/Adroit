// Arranging the details panel on the settings page: each tab and each part of
// the overview shown or left out, and moved up or down.

import { element } from "./dom.ts";
import {
  PANEL_LABELS,
  type PanelArrangement,
  panelArrangement,
  shifted,
  toggled,
} from "./panel.ts";

export interface PanelKeeping {
  read(): PanelArrangement;
  keep(arrangement: PanelArrangement): void;
  forget(): void;
}

export function panelEditor(keeping: PanelKeeping): HTMLElement {
  const body = element("div", { className: "panel-editor" });
  const draw = () => {
    const now = keeping.read();
    const change = (next: PanelArrangement) => {
      keeping.keep(next);
      draw();
    };
    const side = (which: keyof PanelArrangement, legend: string) => {
      const fieldset = element(
        "fieldset",
        { className: "settings-fields panel-editor-side" },
        element("legend", { className: "settings-legend" }, legend),
        element(
          "ol",
          { className: "panel-editor-list" },
          ...now[which].map((one, at, all) => {
            const label = PANEL_LABELS[one.name] ?? one.name;
            const shown = element("input", { type: "checkbox", ariaLabel: `Show ${label}` });
            shown.checked = one.shown;
            shown.addEventListener("change", () =>
              change(toggled(now, which, one.name, shown.checked)),
            );
            const move = (by: -1 | 1, text: string, title: string) => {
              const button = element(
                "button",
                { type: "button", className: "button panel-editor-move", title, ariaLabel: title },
                text,
              );
              button.disabled = by < 0 ? at === 0 : at === all.length - 1;
              button.addEventListener("click", () => change(shifted(now, which, one.name, by)));
              return button;
            };
            const item = element(
              "li",
              { className: "panel-editor-item" },
              element("label", { className: "settings-choice" }, shown, label),
              move(-1, "↑", `Move ${label} up`),
              move(1, "↓", `Move ${label} down`),
            );
            item.dataset.name = one.name;
            return item;
          }),
        ),
      );
      fieldset.dataset.side = which;
      return fieldset;
    };
    const reset = element(
      "button",
      { type: "button", className: "button panel-editor-reset" },
      "Put Adroit's back",
    );
    reset.disabled = JSON.stringify(now) === JSON.stringify(panelArrangement(null));
    reset.addEventListener("click", () => {
      keeping.forget();
      draw();
    });
    body.replaceChildren(
      side("tabs", "Tabs of a session's details"),
      side("overview", "What a session's overview shows"),
      element(
        "p",
        { className: "settings-note" },
        "A session opened from now on is arranged so. A tab or part a session does not have is skipped, and the first stays when all are left out.",
      ),
      reset,
    );
  };
  draw();
  return body;
}
