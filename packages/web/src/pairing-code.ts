// The code a device shows to be paired, as it is typed: six digits, shown in
// two groups as the device shows them.

import { element } from "./dom.ts";

const DIGITS = 6;

/** What is typed, as a code is shown: its digits alone, grouped as `123-456`. */
export function codeShown(typed: string): string {
  const digits = digitsOf(typed).slice(0, DIGITS);
  return digits.length > DIGITS / 2
    ? `${digits.slice(0, DIGITS / 2)}-${digits.slice(DIGITS / 2)}`
    : digits;
}

export function isWhole(code: string): boolean {
  return digitsOf(code).length === DIGITS;
}

/** Where the caret stands in `shown` after as many digits as stood before it at `at` in `typed`. */
export function caretIn(shown: string, typed: string, at: number): number {
  let left = digitsOf(typed.slice(0, at)).length;
  let caret = 0;
  while (left > 0 && caret < shown.length) if (/\d/.test(shown[caret++] ?? "")) left -= 1;
  return caret;
}

/** Full-width digits too, as a Japanese input method types them. */
function digitsOf(text: string): string {
  return text.normalize("NFKC").replace(/\D/g, "");
}

export interface CodeField {
  element: HTMLInputElement;
  /** The code typed, once it is whole. */
  code(): string | undefined;
}

/** A field that takes a code; `changed` is told whether it is whole. */
export function codeField(label: string, changed: (whole: boolean) => void): CodeField {
  const input = element("input", {
    type: "text",
    className: "settings-text settings-code",
    placeholder: "000-000",
    spellcheck: false,
    autocomplete: "off",
    autocapitalize: "off",
    inputMode: "numeric",
    ariaLabel: label,
  });
  const draw = () => {
    const typed = input.value;
    const shown = codeShown(typed);
    if (shown !== typed) {
      const caret = caretIn(shown, typed, input.selectionStart ?? typed.length);
      input.value = shown;
      input.setSelectionRange(caret, caret);
    }
    changed(isWhole(shown));
  };
  // What an input method is still composing is left to it.
  input.addEventListener("input", (event) => {
    if (!(event instanceof InputEvent && event.isComposing)) draw();
  });
  input.addEventListener("compositionend", draw);
  return {
    element: input,
    code: () => (isWhole(input.value) ? codeShown(input.value) : undefined),
  };
}
