import "./term.css";
import "./view.css";
import { attachTerminal, type TerminalChannel } from "./attach.ts";
import { clipboardShortcut, keyInput, textInput } from "./input.ts";
import { apply, type Model } from "./model.ts";
import { DomRenderer, type Metrics } from "./render.ts";
import { repairCopy, selected } from "./selection.ts";
import { Shadow } from "./shadow.ts";

type KeyInput = NonNullable<ReturnType<typeof keyInput>>;

export class TerminalView {
  readonly element = document.createElement("div");
  readonly ready: Promise<void>;
  readonly done: Promise<string | undefined>;
  readonly #screen = new DomRenderer();
  readonly #input = document.createElement("textarea");
  readonly #preedit = document.createElement("span");
  readonly #events = new AbortController();
  readonly #held = new Map<string, KeyInput>();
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
  #uncopy: () => void;

  constructor(channel: TerminalChannel, fontSize = 14, resizeEnabled = true) {
    this.#channel = channel;
    this.#resizeEnabled = resizeEnabled;
    this.#metrics.fontSize = fontSize;
    this.#metrics.cellHeight = Math.ceil((fontSize * 10) / 7);
    this.element.className = "term-view";
    this.element.dataset.state = "opening";
    this.#input.className = "term-input";
    this.#input.setAttribute("aria-label", "Terminal input");
    this.#input.autocapitalize = "off";
    this.#input.autocomplete = "off";
    this.#input.spellcheck = false;
    this.#input.disabled = true;
    this.#preedit.className = "term-preedit term-screen";
    this.#preedit.hidden = true;
    this.element.append(this.#screen.element, this.#input, this.#preedit);
    this.#uncopy = repairCopy(this.#screen.element, () => this.#model);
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

  focus(): void {
    if (this.#closed) return;
    this.#focusRequested = true;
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
    this.#closed = true;
    this.#events.abort();
    this.#input.disabled = true;
    clearTimeout(this.#commitTimer);
    this.#observer?.disconnect();
    this.#uncopy();
    this.#held.clear();
    if (this.#attachment) this.#attachment.close();
    else this.#channel.close();
  }

  async #open(): Promise<void> {
    const size = this.#metrics.fontSize;
    await Promise.all(
      ["", "600 ", "italic ", "italic 600 "].map((style) =>
        document.fonts.load(`${style}${size}px "Adroit Terminal"`),
      ),
    );
    if (this.#closed) return;
    if (!this.element.isConnected) throw new Error("attach the terminal view before opening it");
    const measure = document.createElement("span");
    measure.className = "term-screen term-view-measure";
    measure.style.fontSize = `${size}px`;
    measure.textContent = "M".repeat(100);
    measure.style.position = "fixed";
    measure.style.visibility = "hidden";
    document.body.append(measure);
    this.#metrics.cellWidth = measure.getBoundingClientRect().width / 100;
    measure.remove();
    if (this.#metrics.cellWidth <= 0) throw new Error("the terminal font could not be measured");
    this.#attachment = attachTerminal(this.#channel, new Shadow(), {
      rows: 24,
      cols: 80,
      draw: (update, signal) =>
        new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          const cancel = () => {
            cancelAnimationFrame(frame);
            resolve();
          };
          const frame = requestAnimationFrame(() => {
            signal.removeEventListener("abort", cancel);
            if (!signal.aborted) {
              this.#model = apply(this.#model, update);
              if (this.#model) {
                this.#screen.draw(this.#model, this.#metrics);
                this.#positionInput();
              }
            }
            resolve();
          });
          signal.addEventListener("abort", cancel, { once: true });
        }),
    });
    this.#observer = new ResizeObserver(() => this.#resize());
    this.#observer.observe(this.element);
    this.element.dataset.state = "connected";
    this.#resize();
    this.#send({ type: "color_scheme", dark: matchMedia("(prefers-color-scheme: dark)").matches });
    this.#input.disabled = false;
    if (this.#focusRequested) this.focus();
    this.#send({
      type: "focus_change",
      focused: document.activeElement === this.#input && document.hasFocus(),
    });
  }

  #send(input: unknown): void {
    if (this.#closed || !this.#attachment) return;
    void this.#attachment.input(input).catch(() => {});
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
  #commit(text: string): void {
    if (text) this.#send(textInput("key_bytes", text));
    this.#input.value = "";
    this.#preedit.hidden = true;
  }
  #release(): void {
    for (const input of this.#held.values())
      this.#send({ ...input, event: { ...input.event, text: null, kind: "release" } });
    this.#held.clear();
  }

  #bind(): void {
    const options = { signal: this.#events.signal };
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
    this.#screen.element.addEventListener(
      "pointerup",
      () => {
        if (!selected(this.#screen.element)) this.focus();
      },
      options,
    );
    this.element.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented) return;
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
    this.#input.addEventListener(
      "focus",
      () => this.#send({ type: "focus_change", focused: true }),
      options,
    );
    this.#input.addEventListener(
      "blur",
      () => {
        this.#release();
        this.#send({ type: "focus_change", focused: false });
      },
      options,
    );
    window.addEventListener(
      "blur",
      () => {
        this.#release();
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
