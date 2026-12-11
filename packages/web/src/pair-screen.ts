// Pairing a browser: the code the user types on the machine, in a card, or
// word that it pairs with the code its address gave.

import { element } from "./dom.ts";

export function pairScreen(code: string | undefined, back?: () => void): HTMLElement {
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
