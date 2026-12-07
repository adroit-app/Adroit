// A view an extension's command answered with, shown over the page until the
// user closes it.

import { element } from "./dom.ts";

/** Shows `drawn`, a view drawn, under `title` until the user closes it. */
export function showView(title: string, drawn: HTMLElement): void {
  const close = element("button", { type: "button", className: "view-close" }, "Close");
  const dialog = element(
    "dialog",
    { className: "view-dialog", ariaLabel: title },
    element("h2", {}, title),
    element("div", { className: "view-body" }, drawn),
    close,
  );
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
