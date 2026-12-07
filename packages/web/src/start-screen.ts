// Starting a session, in the content: adroit-chat's start form, with the
// name of a new worktree to start it in asked beside it.

import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import type { Shell } from "./shell.ts";

export interface StartScreen {
  /** The name of the worktree to start in; empty to work in the folder itself. */
  worktree(): string;
}

/** The start screen around adroit-chat's `form`, its worktree's name filled with `worktree`. */
export function startScreen(
  frame: Shell,
  machine: string,
  form: HTMLElement,
  worktree = "",
): StartScreen {
  // The start form is adroit-chat's and knows nothing of worktrees.
  const input = element("input", {
    type: "text",
    className: "field-input",
    placeholder: "Leave empty to work in the folder itself",
    spellcheck: false,
    value: worktree,
  });
  const field = element(
    "label",
    { className: "field worktree" },
    element("span", { className: "field-label" }, icon("git-branch", 14), "New worktree"),
    input,
  );
  frame.center.replaceChildren(
    element("div", { className: "center-content start-page" }, form, field),
  );
  frame.details.replaceChildren();
  frame.describes(false);
  frame.crumbs([
    { icon: "device-desktop", text: machine },
    { icon: "plus", text: "New session" },
  ]);
  return { worktree: () => input.value.trim() };
}
