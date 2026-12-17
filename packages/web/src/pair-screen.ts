// Pairing a browser: the code the user types on the machine, in a card, or
// word that it pairs with the code its address gave.

import type { PairingState } from "./pairing-attempt.ts";
import { element } from "./dom.ts";

export function pairScreen(
  code: string | undefined,
  back?: () => void,
  state: PairingState = "queued",
): HTMLElement {
  const told = pairingInstructions(code, state);
  return element(
    "div",
    { className: "pair-page" },
    element(
      "div",
      { className: "pair-card" },
      element(
        "h1",
        { className: "start-title" },
        back === undefined ? "Pair this browser" : "Pair this device",
      ),
      ...told,
      ...(back === undefined ? [] : [backButton(back)]),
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
            ? "Allow pairing in an already connected Adroit: open Settings → Accept connections → Allow pairing. Or run adroit-next pair on the machine. This page will continue automatically."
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
          element("pre", {}, "adroit-next pair"),
        ];
}

/**
 * Asks for the address of the machine to pair with, where no machine served
 * the page, and gives it once it names one.
 */
export function addressScreen(
  read: (given: string) => string | undefined,
  problem?: string,
): {
  screen: HTMLElement;
  address: Promise<string>;
} {
  const field = element("input", {
    type: "text",
    className: "field-input",
    name: "machine-address",
    placeholder: "mac.example.ts.net",
    autocomplete: "off",
    spellcheck: false,
  });
  field.setAttribute("autocapitalize", "none");
  const wrong = element("p", { className: "problem" }, problem ?? "");
  const go = element("button", { type: "submit", className: "button" }, "Pair");
  const form = element(
    "form",
    { className: "pair-address field" },
    element(
      "label",
      { className: "field" },
      element("span", { className: "field-label" }, "The machine's address"),
      field,
    ),
    go,
    wrong,
  );
  const address = new Promise<string>((resolve) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const named = read(field.value);
      if (named === undefined) wrong.textContent = "That names no machine.";
      else resolve(named);
    });
  });
  const screen = element(
    "div",
    { className: "pair-page" },
    element(
      "div",
      { className: "pair-card" },
      element("h1", { className: "start-title" }, "Pair this device"),
      element(
        "p",
        {},
        "Name the machine to pair with by the address of its page, as tailscale serve gives it.",
      ),
      form,
    ),
  );
  return { screen, address };
}

function backButton(back: () => void): HTMLElement {
  const button = element(
    "button",
    { type: "button", className: "button" },
    "Pair with another machine",
  );
  button.addEventListener("click", () => {
    button.disabled = true;
    button.textContent = "Going back…";
    back();
  });
  return button;
}
