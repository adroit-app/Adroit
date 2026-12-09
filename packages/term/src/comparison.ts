// A development surface for comparing both renderers on one native-parser trace.
import traceUrl from "../fixtures/rendering.json?url&inline";
import { apply, type Model } from "./model.ts";
import { DomRenderer, type Metrics, type Renderer, SvgRenderer } from "./render.ts";
import { repairCopy, selectAll } from "./selection.ts";
import { Shadow } from "./shadow.ts";
import "./term.css";
import "./comparison.css";

interface Trace {
  rows: number;
  cols: number;
  initial: string;
  updates: string[];
}
const trace = fetch(traceUrl).then((response) => response.json() as Promise<Trace>);
const bytes = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

export class TerminalComparison extends HTMLElement {
  readonly #dom = new DomRenderer();
  readonly #svg = new SvgRenderer();
  readonly #status = element("p", "term-comparison-status", "Loading terminal shadow…");
  readonly #replay = element("button", "primary", "Replay 1,024 updates");
  readonly #reset = element("button", "", "Reset sample");
  readonly #font = element("input");
  readonly #fontValue = element("output", "", "14 px");
  readonly #stats = element("p", "term-comparison-stats", "No measurement yet.");
  readonly #copies = [
    element("pre", "term-copy", "Select text, then copy."),
    element("pre", "term-copy", "Select text, then copy."),
  ];
  #shadow?: Shadow;
  #model?: Model;
  #metrics: Metrics = { cellWidth: 8.4, cellHeight: 20, fontSize: 14 };
  #generation = 0;
  #cleanups: Array<() => void> = [];
  #playing = false;
  #built = false;

  #build(): void {
    this.className = "term-comparison";
    this.dataset.shotReady = "false";
    const heading = element("header", "term-comparison-heading");
    heading.append(
      element("h1", undefined, "Terminal rendering"),
      element(
        "p",
        undefined,
        "The same felis screen, rendered as HTML rows and SVG text. Select Japanese, wrapped lines and symbols to compare.",
      ),
    );
    const toolbar = element("div", "term-comparison-toolbar");
    this.#font.type = "range";
    this.#font.min = "10";
    this.#font.max = "20";
    this.#font.step = "1";
    this.#font.value = "14";
    this.#font.setAttribute("aria-label", "Terminal font size");
    const font = element("label", "term-comparison-font", "Font size");
    font.append(this.#font, this.#fontValue);
    toolbar.append(this.#replay, this.#reset, font);
    this.#status.setAttribute("role", "status");
    const panes = element("div", "term-comparison-panes");
    panes.append(this.#pane(this.#dom, "DOM", 0), this.#pane(this.#svg, "SVG", 1));
    const results = element("section", "term-comparison-results");
    results.append(
      element("h2", undefined, "Update cost"),
      this.#stats,
      element(
        "p",
        "term-comparison-caption",
        "CPU time to apply 1,024 identical row updates, excluding paint. The worker decodes each update once; both renderers receive the same rows.",
      ),
    );
    this.append(heading, toolbar, this.#status, panes, results);
    this.#replay.onclick = () => void this.#run().catch((error) => this.#failure(error));
    this.#reset.onclick = () => void this.#sample().catch((error) => this.#failure(error));
    this.#font.oninput = () => void this.#measure().catch((error) => this.#failure(error));
    this.#busy(true);
  }

  connectedCallback(): void {
    const generation = ++this.#generation;
    if (!this.#built) {
      this.#built = true;
      this.#build();
    }
    this.#shadow = new Shadow();
    this.#cleanups = [this.#dom, this.#svg].map((renderer, index) =>
      repairCopy(
        renderer.element,
        () => this.#model,
        (text) => {
          const output = this.#copies[index];
          if (output) output.textContent = text;
        },
        renderer === this.#dom ? (row) => this.#dom.text(row) : undefined,
      ),
    );
    void this.#measure(generation)
      .then(() => this.#sample(generation))
      .catch((error) => this.#failure(error));
  }
  disconnectedCallback(): void {
    ++this.#generation;
    this.#playing = false;
    this.#shadow?.close();
    this.#shadow = undefined;
    this.#model = undefined;
    this.#dom.close();
    for (const cleanup of this.#cleanups) cleanup();
    this.#cleanups = [];
  }

  #pane(renderer: Renderer, name: string, index: number): HTMLElement {
    const pane = element("section", "term-comparison-pane");
    pane.dataset.renderer = name.toLowerCase();
    const header = element("header");
    const select = element("button", undefined, "Select sample");
    select.onclick = () => {
      renderer.element.focus();
      selectAll(renderer.element);
    };
    const copy = element("button", undefined, "Copy sample");
    copy.onclick = () => {
      renderer.element.focus();
      selectAll(renderer.element);
      if (!document.execCommand("copy"))
        this.#status.textContent = "Selection ready. Use your browser’s Copy command.";
    };
    header.append(element("h2", undefined, name), select, copy);
    const viewport = element("div", "term-comparison-viewport");
    viewport.append(renderer.element);
    const footer = element("footer");
    footer.append(element("h3", undefined, "Copied text"));
    const output = this.#copies[index];
    if (output) footer.append(output);
    pane.append(header, viewport, footer);
    return pane;
  }

  async #measure(generation = this.#generation): Promise<void> {
    const size = Number(this.#font.value);
    await Promise.all(
      ["", "600 ", "italic ", "italic 600 "].map((style) =>
        document.fonts.load(`${style}${size}px "Adroit Terminal"`),
      ),
    );
    if (generation !== this.#generation || !this.isConnected || size !== Number(this.#font.value))
      return;
    const measure = element("span", "term-screen term-measure", "M".repeat(100));
    measure.style.fontSize = `${size}px`;
    this.append(measure);
    const width = measure.getBoundingClientRect().width / 100;
    measure.remove();
    this.#metrics = { cellWidth: width, cellHeight: Math.ceil((size * 10) / 7), fontSize: size };
    this.#fontValue.textContent = `${size} px`;
    if (this.#model) {
      this.#dom.draw(this.#model, this.#metrics);
      this.#svg.draw(this.#model, this.#metrics);
    }
  }

  async #sample(generation = this.#generation): Promise<void> {
    const sample = await trace;
    const shadow = this.#shadow;
    if (!shadow || generation !== this.#generation) return;
    this.#busy(true);
    await shadow.start(sample.rows, sample.cols, {
      width: this.#metrics.cellWidth,
      height: this.#metrics.cellHeight,
    });
    const { update } = await shadow.feed(bytes(sample.initial));
    if (generation !== this.#generation) return;
    this.#model = apply(undefined, update);
    if (!this.#model) throw new Error("the reference screen did not finish rehydrating");
    this.#dom.draw(this.#model, this.#metrics);
    this.#svg.draw(this.#model, this.#metrics);
    this.dataset.shotReady = "true";
    this.#status.textContent = `Ready. ${sample.cols} columns × ${sample.rows} rows, one shared WASM shadow.`;
    this.#busy(false);
  }

  async #run(): Promise<void> {
    if (this.#playing || !this.#shadow) return;
    this.#playing = true;
    const generation = this.#generation;
    try {
      await this.#sample(generation);
      this.#busy(true);
      document.getSelection()?.removeAllRanges();
      const sample = await trace;
      const shadow = this.#shadow;
      if (!shadow) return;
      let dom = 0,
        svg = 0,
        decode = 0;
      for (let index = 0; index < 1024; index++) {
        const encoded = sample.updates[index % sample.updates.length];
        if (!encoded) throw new Error("the reference trace has no row updates");
        const reply = await shadow.feed(bytes(encoded));
        if (generation !== this.#generation) return;
        decode += reply.ms;
        this.#model = apply(this.#model, reply.update);
        if (!this.#model) throw new Error("the terminal shadow returned no screen");
        const draw = (renderer: Renderer) => {
          const start = performance.now();
          renderer.draw(this.#model as Model, this.#metrics);
          return performance.now() - start;
        };
        if (index % 2 === 0) {
          dom += draw(this.#dom);
          svg += draw(this.#svg);
        } else {
          svg += draw(this.#svg);
          dom += draw(this.#dom);
        }
        if (index % 32 === 31) {
          this.#status.textContent = `Replaying… ${index + 1} / 1,024`;
          await frame();
        }
      }
      this.#stats.textContent = `DOM ${dom.toFixed(2)} ms   SVG ${svg.toFixed(2)} ms   Shared shadow ${decode.toFixed(2)} ms`;
      this.#stats.dataset.dom = String(dom);
      this.#stats.dataset.svg = String(svg);
      this.#stats.dataset.shadow = String(decode);
      this.#status.textContent = "Replay complete. Reset the sample to compare selection again.";
    } finally {
      if (generation === this.#generation) {
        this.#playing = false;
        this.#busy(false);
      }
    }
  }
  #busy(busy: boolean): void {
    this.#replay.disabled = busy;
    this.#reset.disabled = busy;
    this.#font.disabled = busy;
  }
  #failure(error: unknown): void {
    if (!this.isConnected) return;
    this.dataset.shotReady = "error";
    this.#status.textContent = `Terminal comparison failed: ${String(error)}`;
    this.#busy(false);
  }
}

if (!customElements.get("adroit-terminal-comparison"))
  customElements.define("adroit-terminal-comparison", TerminalComparison);
