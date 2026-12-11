// A binding's keys, typed as keys.toml writes them or recorded as they are
// pressed.

import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { recordPress } from "./key-recording.ts";

/** The event a field sends up as it starts or ends recording, `detail` saying which. */
export const RECORDING = "key-recording";

/** How long recording keys waits for another before it ends. */
const RECORD_WAIT = 2000;

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

export interface KeyField {
  element: HTMLElement;
  value(): string;
  recording(): boolean;
  focus(): void;
}

/**
 * Keys typed as keys.toml writes them, or recorded as they are pressed: a
 * new binding starts recording, which ends after a pause or on Done.
 */
export function keyField(
  initial: string,
  recordAtOnce: boolean,
  changed: () => void,
  enter: () => void,
): KeyField {
  const input = element("input", {
    type: "text",
    className: "binding-recorder",
    ariaLabel: "Keys",
    spellcheck: false,
    autocomplete: "off",
  });
  input.value = initial;
  const buttons = element("div", { className: "binding-recorder-buttons" });
  const hint = element(
    "div",
    { className: "binding-note" },
    "Press each key of the sequence; Backspace takes the last one back. It ends by itself after a pause.",
  );
  let recording = false;
  let before = "";
  let recorded: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = (restore: boolean) => {
    clearTimeout(timer);
    if (restore) input.value = before;
    recording = false;
    draw();
    input.focus();
    changed();
  };
  const start = () => {
    before = input.value;
    recorded = [];
    input.value = "";
    recording = true;
    draw();
    input.focus();
    changed();
  };
  const draw = () => {
    input.dispatchEvent(new CustomEvent(RECORDING, { bubbles: true, detail: recording }));
    input.readOnly = recording;
    input.classList.toggle("recording", recording);
    input.placeholder = recording ? "Press the keys…" : "Ctrl+q h, g g";
    hint.hidden = !recording;
    if (recording) {
      const done = element("button", { type: "button", className: "button" }, "Done");
      done.addEventListener("click", () => stop(false));
      const cancel = element("button", { type: "button", className: "button" }, "Cancel");
      cancel.addEventListener("click", () => stop(true));
      buttons.replaceChildren(done, cancel);
    } else {
      const record = element(
        "button",
        { type: "button", className: "button", title: "Press the keys to bind" },
        icon("keyboard", 14),
        "Record",
      );
      record.addEventListener("click", start);
      buttons.replaceChildren(record);
    }
  };
  input.addEventListener("input", changed);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (!recording) {
      if (event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      enter();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const next = recordPress(recorded, event, MAC);
    if (next === undefined) return;
    recorded = next;
    input.value = recorded.join(" ");
    changed();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (recording && input.isConnected) stop(false);
    }, RECORD_WAIT);
  });
  if (recordAtOnce) {
    recording = true;
    input.value = "";
  }
  draw();
  return {
    element: element(
      "div",
      { className: "binding-field" },
      element("div", { className: "binding-fields" }, input, buttons),
      hint,
    ),
    value: () => input.value,
    recording: () => recording,
    focus: () => input.focus(),
  };
}
