import "./term.css";
import "./view.css";
import { attachTerminal, type Palette, type TerminalChannel } from "./attach.ts";
import { clipboardShortcut, keyInput, textInput, submits } from "./input.ts";
import { apply, type Model } from "./model.ts";
import { DomRenderer, type Metrics } from "./render.ts";
import { beginSelection, repairCopy, selected } from "./selection.ts";
import { buttonChanges, pointerInput, PointerWheel, type PointerFacts } from "./pointer-input.ts";
import { Shadow } from "./shadow.ts";

type KeyInput = NonNullable<ReturnType<typeof keyInput>>;

export class TerminalView {
  readonly element = document.createElement("div");
  readonly ready: Promise<void>;
  readonly done: Promise<string | undefined>;
  /** A user Enter input reached this window's terminal connection. */
  submitted?: () => void;
  readonly #screen = new DomRenderer();
  readonly #input = document.createElement("textarea");
  readonly #preedit = document.createElement("span");
  readonly #history = document.createElement("button");
  readonly #events = new AbortController();
  readonly #held = new Map<string, KeyInput>();
  readonly #reported = new Map<number, PointerFacts>();
  readonly #wheel = new PointerWheel();
  readonly #channel: TerminalChannel;
  #attachment?: ReturnType<typeof attachTerminal>;
  #observer?: ResizeObserver;
  #model?: Model;
  #metrics: Metrics = { fontSize: 14, cellWidth: 8.4, cellHeight: 20 };
  #closed = false;
  #composing = false;
  #ending = false;
  #committed?: string;
  #commitTimer?: ReturnType<typeof setTimeout>;
  #selecting = false;
  #focusRequested = false;
  #geometry = "";
  #resizeEnabled = true;
  // Wheel input may be queued before the host has reported its new viewport.
  #historyIntent = false;
  #uncopy: () => void;
  #palette?: Palette;

  constructor(channel: TerminalChannel, fontSize = 14, resizeEnabled = true) {
    this.#channel = channel;
    this.#resizeEnabled = resizeEnabled;
    this.#metrics.fontSize = fontSize;
    this.#metrics.cellHeight = Math.ceil((fontSize * 10) / 7);
    this.element.className = "term-view";
    this.element.dataset.state = "opening";
    this.element.dataset.mouseReporting = "false";
    this.element.dataset.viewportOffset = "0";
    this.element.dataset.viewportMax = "0";
    this.#input.className = "term-input";
    this.#input.setAttribute("aria-label", "Terminal input");
    this.#input.autocapitalize = "off";
    this.#input.autocomplete = "off";
    this.#input.spellcheck = false;
    this.#input.disabled = true;
    this.#preedit.className = "term-preedit term-screen";
    this.#preedit.hidden = true;
    this.#history.type = "button";
    this.#history.className = "term-history";
    this.#history.setAttribute("aria-label", "Back to live terminal");
    this.#history.hidden = true;
    this.element.append(this.#screen.element, this.#input, this.#preedit, this.#history);
    this.#uncopy = repairCopy(
      this.#screen.element,
      () => this.#model,
      undefined,
      (row) => this.#screen.text(row),
    );
    this.#bind();
    this.ready = this.#open();
    this.done = this.ready
      .then(() => this.#attachment?.done)
      .then(
        (reason) => {
          if (!this.#closed) this.element.dataset.state = reason ? "failed" : "ended";
          this.close();
          return reason;
        },
        (error) => {
          this.element.dataset.state = "failed";
          this.close();
          return error instanceof Error ? error.message : String(error);
        },
      );
  }

  /** Draws the terminal in `palette`, from its start when it has not started yet. */
  set palette(palette: Palette) {
    this.#palette = palette;
    void this.#attachment?.theme(palette).catch(() => {});
  }

  focus(): void {
    if (this.#closed) return;
    this.#focusRequested = true;
    this.#dropLeftComposition();
    if (!this.#input.disabled) this.#input.focus({ preventScroll: true });
  }
  resizeEnabled(on: boolean): void {
    if (on === this.#resizeEnabled) return;
    this.#resizeEnabled = on;
    if (on) {
      this.#geometry = "";
      this.#resize();
    }
  }
  async idle(): Promise<void> {
    await this.ready;
    await this.#attachment?.idle();
  }
  close(): void {
    if (this.#closed) return;
    this.#release();
    this.#releasePointers();
    this.#closed = true;
    this.#events.abort();
    this.#input.disabled = true;
    this.element.dataset.focused = "false";
    this.#history.disabled = true;
    clearTimeout(this.#commitTimer);
    this.#observer?.disconnect();
    this.#uncopy();
    this.#screen.close();
    this.#held.clear();
    if (this.#attachment) {
      const attachment = this.#attachment;
      const timeout = setTimeout(() => attachment.close(), 1000);
      void attachment.idle().finally(() => {
        clearTimeout(timeout);
        attachment.close();
      });
    } else this.#channel.close();
  }

  async #open(): Promise<void> {
    const size = this.#metrics.fontSize;
    // Kept on the view: cells measured in one family must not be drawn in
    // another the page names later.
    const family =
      getComputedStyle(document.documentElement).getPropertyValue("--terminal-font").trim() ||
      '"Adroit Terminal"';
    this.element.style.setProperty("--terminal-font", family);
    await Promise.all(
      ["", "600 ", "italic ", "italic 600 "].map((style) =>
        document.fonts.load(`${style}${size}px ${family}`),
      ),
    );
    if (this.#closed) return;
    if (!this.element.isConnected) throw new Error("attach the terminal view before opening it");
    const measure = document.createElement("span");
    measure.className = "term-screen term-view-measure";
    measure.style.fontSize = `${size}px`;
    measure.style.setProperty("--terminal-font", family);
    measure.textContent = "M".repeat(100);
    measure.style.position = "fixed";
    measure.style.visibility = "hidden";
    document.body.append(measure);
    this.#metrics.cellWidth = measure.getBoundingClientRect().width / 100;
    measure.remove();
    if (this.#metrics.cellWidth <= 0) throw new Error("the terminal font could not be measured");
    this.#attachment = attachTerminal(this.#channel, new Shadow(), {
      palette: this.#palette,
      rows: 24,
      cols: 80,
      cellSize: { width: this.#metrics.cellWidth, height: this.#metrics.cellHeight },
      draw: (update, signal) =>
        new Promise<void>((resolve) => {
          if (signal.aborted || this.#closed) {
            resolve();
            return;
          }
          const cancel = () => {
            cancelAnimationFrame(frame);
            resolve();
          };
          const frame = requestAnimationFrame(() => {
            signal.removeEventListener("abort", cancel);
            if (!signal.aborted && !this.#closed) {
              this.#model = apply(this.#model, update);
              if (this.#model) {
                this.element.style.backgroundColor = this.#model.background;
                this.element.dataset.mouseReporting = String(this.#model.mouse);
                const viewport = this.#model.viewport;
                this.element.dataset.viewportOffset = String(viewport.offset);
                this.element.dataset.viewportMax = String(viewport.max);
                this.#history.hidden = viewport.offset === 0;
                this.#history.textContent = `Back to live (${viewport.offset} lines)`;
                this.#screen.draw(this.#model, this.#metrics);
                this.#positionInput();
              }
            }
            resolve();
          });
          signal.addEventListener("abort", cancel, { once: true });
        }),
    });
    this.#observer = new ResizeObserver(() => {
      this.#dropLeftComposition();
      this.#showFocus();
      this.#resize();
    });
    this.#observer.observe(this.element);
    this.element.dataset.state = "connected";
    this.#resize();
    this.#send({ type: "color_scheme", dark: matchMedia("(prefers-color-scheme: dark)").matches });
    this.#input.disabled = false;
    if (this.#focusRequested) this.focus();
    this.#showFocus();
    this.#send({
      type: "focus_change",
      focused: document.activeElement === this.#input && document.hasFocus(),
    });
  }

  #send(input: unknown): void {
    if (this.#closed || !this.#attachment) return;
    const message = input as { type?: string; event?: { kind?: string } } | undefined;
    const typing =
      message?.type === "key_bytes" ||
      message?.type === "paste" ||
      (message?.type === "key" && message.event?.kind !== "release");
    if (typing && (this.#historyIntent || (this.#model?.viewport.offset ?? 0) > 0)) this.#live();
    const submitted = submits(input) ? this.submitted : undefined;
    void this.#attachment
      .input(input)
      .then(() => submitted?.())
      .catch(() => {});
  }

  #live(): void {
    this.#historyIntent = false;
    if (!this.#closed)
      void this.#attachment?.input({ type: "viewport", lines_from_bottom: 0 }).catch(() => {});
  }

  #scroll(rows: number): void {
    if (this.#closed || !this.#attachment || rows === 0) return;
    this.#historyIntent = true;
    void this.#attachment.scroll(rows).catch(() => {});
  }
  #resize(): void {
    if (!this.#resizeEnabled || !this.#attachment) return;
    const width = Math.max(0, this.element.clientWidth - 16);
    const height = Math.max(0, this.element.clientHeight - 16);
    if (width === 0 || height === 0) return;
    const dims = {
      cols: Math.max(1, Math.floor(width / this.#metrics.cellWidth)),
      rows: Math.max(1, Math.floor(height / this.#metrics.cellHeight)),
      pixel_w: width,
      pixel_h: height,
    };
    const geometry = JSON.stringify(dims);
    if (geometry === this.#geometry) return;
    this.#geometry = geometry;
    this.#send({ type: "resize", dims });
    // Felis transfers size ownership on input, not focus. An empty raw input
    // claims this window's preceding resize without typing into the program.
    void this.#attachment.input({ type: "key_bytes", bytes: "" }).catch(() => {});
  }
  #positionInput(): void {
    const cursor = this.#model?.cursor;
    const left = 8 + (cursor?.col ?? 0) * this.#metrics.cellWidth;
    const top = 8 + (cursor?.row ?? 0) * this.#metrics.cellHeight;
    for (const node of [this.#input, this.#preedit]) {
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
      node.style.fontSize = `${this.#metrics.fontSize}px`;
      node.style.lineHeight = `${this.#metrics.cellHeight}px`;
    }
  }

  #showFocus(): void {
    this.element.dataset.focused = String(this.#input.matches(":focus"));
  }

  #pointerGeometry() {
    const rect = this.#screen.element.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      rows: this.#model?.rows ?? 0,
      cols: this.#model?.cols ?? 0,
      cellWidth: this.#metrics.cellWidth,
      cellHeight: this.#metrics.cellHeight,
    };
  }

  #releasePointer(id: number, event?: PointerEvent): void {
    const pressed = this.#reported.get(id);
    if (!pressed) return;
    this.#reported.delete(id);
    const facts = event
      ? { ...pointerFacts(event, event.pointerType), button: pressed.button }
      : pressed;
    for (const changed of buttonChanges(pressed.buttons, 0)) {
      const input = pointerInput(
        { ...facts, button: changed.button },
        this.#pointerGeometry(),
        "release",
        true,
      );
      if (input) this.#send(input);
    }
    if (this.element.hasPointerCapture(id)) this.element.releasePointerCapture(id);
  }

  #releasePointers(): void {
    for (const id of this.#reported.keys()) this.#releasePointer(id);
  }
  #commit(text: string): void {
    if (text) this.#send(textInput("key_bytes", text));
    this.#input.value = "";
    this.#preedit.hidden = true;
  }
  /**
   * A browser can take focus from a composition without ending it, as when the
   * view is moved in the page. While the window alone is inactive the input
   * stays the active element, and its composition goes on when it returns.
   */
  #dropLeftComposition(): void {
    if (!this.#composing || document.activeElement === this.#input) return;
    this.#composing = false;
    this.#commit("");
  }
  #release(): void {
    for (const input of this.#held.values())
      this.#send({ ...input, event: { ...input.event, text: null, kind: "release" } });
    this.#held.clear();
  }

  #bind(): void {
    const options = { signal: this.#events.signal };
    this.#history.addEventListener(
      "click",
      () => {
        this.#live();
        this.focus();
      },
      options,
    );
    this.element.addEventListener(
      "pointerdown",
      (event) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        if (
          this.#model?.mouse &&
          event.shiftKey &&
          !event.metaKey &&
          event.button === 0 &&
          event.pointerType !== "touch"
        ) {
          this.#screen.element.focus({ preventScroll: true });
          beginSelection(this.#screen.element, event.clientX, event.clientY);
          return;
        }
        const facts = pointerFacts(event, event.pointerType);
        const input = pointerInput(
          facts,
          this.#pointerGeometry(),
          "press",
          this.#model?.mouse === true,
        );
        if (!input) return;
        event.preventDefault();
        this.#selecting = false;
        this.focus();
        this.#reported.set(event.pointerId, facts);
        this.element.setPointerCapture(event.pointerId);
        this.#send(input);
      },
      options,
    );
    this.element.addEventListener(
      "pointermove",
      (event) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        const facts = pointerFacts(event, event.pointerType);
        const pressed = this.#reported.get(event.pointerId);
        const tracked = pressed !== undefined;
        if (pressed) {
          let buttons = pressed.buttons;
          const changes = buttonChanges(buttons, facts.buttons);
          for (const changed of changes) {
            const input = pointerInput(
              { ...facts, button: changed.button },
              this.#pointerGeometry(),
              changed.action,
              changed.action === "release" || this.#model?.mouse === true,
            );
            if (!input) continue;
            this.#send(input);
            const mask = [1, 4, 2, 8, 16][changed.button] ?? 0;
            buttons = changed.action === "press" ? buttons | mask : buttons & ~mask;
          }
          if (buttons) this.#reported.set(event.pointerId, { ...facts, buttons });
          else this.#reported.delete(event.pointerId);
          if (changes.length > 0) return;
        }
        const input = pointerInput(
          facts,
          this.#pointerGeometry(),
          tracked && event.buttons !== 0 ? "drag" : "motion",
          this.#model?.mouse === true,
        );
        if (!input) return;
        event.preventDefault();
        this.#send(input);
      },
      options,
    );
    this.element.addEventListener(
      "pointerup",
      (event) => {
        if (!this.#reported.has(event.pointerId)) return;
        event.preventDefault();
        this.#releasePointer(event.pointerId, event);
      },
      options,
    );
    for (const name of ["pointercancel", "lostpointercapture"] as const)
      this.element.addEventListener(
        name,
        (event) => this.#releasePointer(event.pointerId),
        options,
      );
    this.element.addEventListener(
      "contextmenu",
      (event) => {
        if (this.#model?.mouse && !event.shiftKey && !event.metaKey) event.preventDefault();
      },
      options,
    );
    this.element.addEventListener(
      "wheel",
      (event) => {
        if (event.metaKey || (event.ctrlKey && (!this.#model?.mouse || event.shiftKey))) return;
        event.preventDefault();
        const buttons = this.#wheel.buttons(event);
        if (!this.#model?.mouse || event.shiftKey) {
          this.#scroll(
            buttons.reduce(
              (rows, button) =>
                rows + (button === "wheel_up" ? 3 : button === "wheel_down" ? -3 : 0),
              0,
            ),
          );
          return;
        }
        for (const button of buttons) {
          const input = pointerInput(
            pointerFacts(event, "mouse"),
            this.#pointerGeometry(),
            "press",
            true,
            button,
          );
          if (input) this.#send(input);
        }
      },
      { ...options, passive: false },
    );
    this.element.addEventListener(
      "pointerdown",
      () => {
        this.#selecting = true;
      },
      { ...options, capture: true },
    );
    window.addEventListener(
      "pointerup",
      () => {
        this.#selecting = false;
      },
      options,
    );
    window.addEventListener(
      "pointercancel",
      () => {
        this.#selecting = false;
      },
      options,
    );
    this.#screen.element.addEventListener(
      "focus",
      () => {
        if (!this.#selecting) this.focus();
      },
      options,
    );
    this.element.addEventListener(
      "pointerup",
      () => {
        if (!selected(this.#screen.element)) this.focus();
      },
      options,
    );
    this.element.addEventListener(
      "keydown",
      (event) => {
        if (
          event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest("button"))
        )
          return;
        if (clipboardShortcut(event, selected(this.#screen.element) !== undefined)) {
          if (/^v$/i.test(event.key) && !event.altKey) this.focus();
          return;
        }
        if (
          event.target !== this.#input &&
          !["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(event.key)
        )
          this.focus();
        if (this.#composing || event.isComposing || event.keyCode === 229) return;
        const input = keyInput(event);
        if (!input) return;
        event.preventDefault();
        event.stopPropagation();
        this.#committed = undefined;
        this.#held.set(event.code || event.key, input);
        this.#send(input);
      },
      options,
    );
    this.element.addEventListener(
      "keyup",
      (event) => {
        const key = event.code || event.key;
        const held = this.#held.get(key);
        if (!held) return;
        this.#held.delete(key);
        event.preventDefault();
        event.stopPropagation();
        this.#send(
          keyInput(event, "release") ?? {
            ...held,
            event: { ...held.event, text: null, kind: "release" },
          },
        );
      },
      options,
    );
    this.#input.addEventListener(
      "beforeinput",
      (event) => {
        if (!(event instanceof InputEvent) || event.isComposing || this.#composing || this.#ending)
          return;
        const key =
          event.inputType === "deleteContentBackward"
            ? "Backspace"
            : event.inputType === "deleteContentForward"
              ? "Delete"
              : event.inputType === "insertLineBreak" || event.inputType === "insertParagraph"
                ? "Enter"
                : undefined;
        if (!key) return;
        event.preventDefault();
        event.stopPropagation();
        const facts = {
          key,
          code: key,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
          shiftKey: false,
          isComposing: false,
          repeat: false,
          location: 0,
        };
        this.#send(keyInput(facts));
        this.#send(keyInput(facts, "release"));
      },
      options,
    );
    this.element.addEventListener(
      "compositionstart",
      () => {
        this.#composing = true;
        this.#committed = undefined;
      },
      options,
    );
    this.element.addEventListener(
      "compositionend",
      (event) => {
        this.#composing = false;
        this.#ending = true;
        queueMicrotask(() => {
          if (this.#closed) return;
          this.#committed = this.#input.value || event.data;
          this.#commit(this.#committed);
          clearTimeout(this.#commitTimer);
          this.#commitTimer = setTimeout(() => {
            this.#committed = undefined;
          }, 0);
          this.#ending = false;
        });
      },
      options,
    );
    this.#input.addEventListener(
      "input",
      () => {
        if (this.#composing || this.#ending) {
          this.#preedit.textContent = this.#input.value;
          this.#preedit.hidden = false;
          return;
        }
        if (this.#committed !== undefined && this.#committed === this.#input.value)
          this.#input.value = "";
        else this.#commit(this.#input.value);
        this.#committed = undefined;
      },
      options,
    );
    this.element.addEventListener(
      "paste",
      (event) => {
        if (!event.clipboardData) return;
        event.preventDefault();
        event.stopPropagation();
        this.focus();
        this.#send(textInput("paste", event.clipboardData.getData("text/plain")));
      },
      options,
    );
    // A focused input taken out of the page tells no focusout; the next focus anywhere does.
    for (const name of ["focusin", "focusout"] as const)
      document.addEventListener(name, () => this.#showFocus(), { ...options, capture: true });
    for (const name of ["focus", "blur"] as const)
      window.addEventListener(name, () => this.#showFocus(), options);
    this.#input.addEventListener(
      "focus",
      () => this.#send({ type: "focus_change", focused: true }),
      options,
    );
    this.#input.addEventListener(
      "blur",
      () => {
        // Some browsers end the composition only after the blur, with its text.
        setTimeout(() => this.#dropLeftComposition(), 0);
        this.#release();
        this.#releasePointers();
        this.#send({ type: "focus_change", focused: false });
      },
      options,
    );
    window.addEventListener(
      "blur",
      () => {
        this.#release();
        this.#releasePointers();
        this.#send({ type: "focus_change", focused: false });
      },
      options,
    );
    window.addEventListener(
      "focus",
      () => {
        if (document.activeElement === this.#input)
          this.#send({ type: "focus_change", focused: true });
      },
      options,
    );
  }
}

function pointerFacts(event: MouseEvent, pointerType: string): PointerFacts {
  return {
    clientX: event.clientX,
    clientY: event.clientY,
    button: event.button,
    buttons: event.buttons,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    pointerType,
  };
}
