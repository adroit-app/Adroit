// Pairing a browser: the code the user types on the machine, in a card.

import { element } from "./dom.ts";

export function pairScreen(code: string): HTMLElement {
  return element(
    "div",
    { className: "pair-page" },
    element(
      "div",
      { className: "pair-card" },
      element("h1", { className: "start-title" }, "Pair this browser"),
      element("p", {}, "On the machine, run the command below and type this code:"),
      element("p", { className: "code" }, code),
      element("pre", {}, "adroit-next pair"),
    ),
  );
}
