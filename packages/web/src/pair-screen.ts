// Pairing a browser: the code the user types on the machine, in a card, or
// word that it pairs with the code its address gave.

import { element } from "./dom.ts";

export function pairScreen(code: string | undefined): HTMLElement {
  const told =
    code === undefined
      ? [element("p", {}, "Pairing with the machine that opened this page…")]
      : [
          element("p", {}, "On the machine, run the command below and type this code:"),
          element("p", { className: "code" }, code),
          element("pre", {}, "adroit-next pair"),
        ];
  return element(
    "div",
    { className: "pair-page" },
    element(
      "div",
      { className: "pair-card" },
      element("h1", { className: "start-title" }, "Pair this browser"),
      ...told,
    ),
  );
}
