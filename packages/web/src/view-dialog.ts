// A view an extension's command answered with, shown over the page until the
// user closes it.

import { element } from "./dom.ts";

/** What a view offers to do from it, as a button beside its close button. */
export interface ViewAction {
  label: string;
  act(): void;
}

/**
 * Shows `drawn`, a view drawn, under `title` until the user closes it, with
 * `action` offered beside, which closes it too.
 */
export function showView(
  title: string,
  drawn: HTMLElement,
  action?: ViewAction,
): HTMLDialogElement {
  const close = element(
    "button",
    { type: "button", className: "view-close", autofocus: true },
    "Close",
  );
  const buttons = element("div", { className: "view-buttons" });
  const dialog = element(
    "dialog",
    { className: "view-dialog", ariaLabel: title },
    element("h2", {}, title),
    element("div", { className: "view-body" }, drawn),
    buttons,
  );
  if (action !== undefined) {
    const act = element("button", { type: "button", className: "view-action" }, action.label);
    act.addEventListener("click", () => {
      dialog.close();
      action.act();
    });
    buttons.append(act);
  }
  buttons.append(close);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
