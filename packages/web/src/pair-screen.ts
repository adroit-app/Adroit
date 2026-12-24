// Pairing a browser: the code the user types on the machine, in a card, or
// word that it pairs with the code its address gave.

import type { PairingState } from "./pairing-attempt.ts";
import { element } from "./dom.ts";

export function pairScreen(code: string | undefined, state: PairingState = "queued"): HTMLElement {
  const told = pairingInstructions(code, state);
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

export function pairingInstructions(code: string | undefined, state: PairingState): HTMLElement[] {
  return state !== "queued"
    ? [
        element(
          "p",
          { role: "status" },
          state === "closed"
            ? "Allow pairing in an already connected Adroit: open Settings → Accept connections → Allow pairing. Or run adroit pair on the machine. This page will continue automatically."
            : state === "busy"
              ? "Other devices are waiting. Finish or refuse those requests in a connected Adroit. This page will try again."
              : "Checking whether the machine accepts pairing requests…",
        ),
      ]
    : code === undefined
      ? [element("p", {}, "Pairing with the machine that opened this page…")]
      : [
          element(
            "p",
            {},
            "In an already connected Adroit, open Settings → Accept connections and enter this code:",
          ),
          element("p", { className: "code" }, code),
          element("p", {}, "Or enter it with this command on the machine:"),
          element("pre", {}, "adroit pair"),
        ];
}
