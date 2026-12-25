// A kept program with disposable attachments; input frames use native vectors.

import expected from "../../term/fixtures/input.json";
import trace from "../../term/fixtures/rendering.json";
import type { TerminalChannel } from "../../term/src/attach.ts";
import { TerminalView } from "../../term/src/view.ts";
import { namedTheme } from "../src/themes.ts";

function button(name: string, words: string, act: () => void) {
  const node = document.createElement("button");
  node.className = `button ${name}`;
  node.textContent = words;
  node.onclick = act;
  return node;
}
function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}
function encode(bytes: Uint8Array): string {
  let value = "";
  for (let at = 0; at < bytes.length; at += 8192)
    value += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(value);
}

class LiveFixture extends HTMLElement {
  #view?: TerminalView;
  /** Draws the terminal in the named theme, from its start when it has not started. */
  theme(name: string) {
    const theme = namedTheme(name);
    if (theme === undefined) throw new Error(`no theme ${name}`);
    const { palette, foreground, background } = theme;
    this.#palette = { palette, foreground, background };
    if (this.#view) this.#view.palette = this.#palette;
  }
  #palette?: { palette: string[]; foreground: string; background: string };
  #stage = document.createElement("div");
  #frames = document.createElement("ol");
  #state = document.createElement("output");
  #built = false;

  connectedCallback() {
    if (!this.#built) {
      this.#built = true;
      this.className = "term-live-fixture";
      this.style.cssText = "display:block;padding:24px;color:var(--text);font:13px system-ui";
      const title = document.createElement("h1");
      title.textContent = "Live terminal input";
      const description = document.createElement("p");
      description.textContent =
        "A native screen trace with real worker input encoding. The fixture keeps its program across attachments; it does not emulate a PTY.";
      this.#stage.className = "live-stage";
      this.#stage.style.cssText = "width:640px;height:360px;max-width:100%";
      this.#frames.className = "live-frames";
      this.#frames.style.cssText =
        "max-height:160px;overflow:auto;font:11px monospace;overflow-wrap:anywhere";
      this.#state.className = "live-state";
      const program = document.createElement("span");
      program.className = "live-program";
      program.textContent = "running";
      const vectors = document.createElement("script");
      vectors.type = "application/json";
      vectors.className = "live-expected";
      vectors.textContent = JSON.stringify(expected);
      const controls = document.createElement("p");
      controls.style.cssText = "display:flex;gap:12px;align-items:center";
      controls.append(
        button("live-clear", "Clear input records", () => {
          this.dataset.liveReady = "false";
          void this.#settled().then(() => {
            this.#frames.replaceChildren();
            this.dataset.liveReady = "true";
          });
        }),
        button("live-detach", "Detach view", () => this.#detach()),
        button("live-reconnect", "Reconnect view", () => this.#open()),
        button("live-resize", "Resize view", () => {
          this.dataset.liveReady = "false";
          this.#stage.style.width = this.#stage.style.width === "640px" ? "800px" : "640px";
          void this.#settled().then(() => {
            this.dataset.liveReady = "true";
          });
        }),
        this.#state,
        program,
      );
      this.append(title, description, controls, this.#stage, this.#frames, vectors);
    }
    this.#open();
  }
  disconnectedCallback() {
    this.#detach();
  }
  #detach() {
    const view = this.#view;
    this.#view = undefined;
    view?.close();
    this.#stage.replaceChildren();
    this.#state.textContent = "detached";
    this.dataset.liveReady = "true";
  }
  async #settled() {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await this.#view?.idle();
  }
  #open() {
    this.#detach();
    this.dataset.liveReady = "false";
    this.#state.textContent = "opening";
    let first = true;
    let closed = false;
    let receive: ((bytes: Uint8Array | undefined) => void) | undefined;
    let screenDrawn = () => {};
    const drawn = new Promise<void>((resolve) => {
      screenDrawn = resolve;
    });
    const channel: TerminalChannel = {
      async recv() {
        if (closed) return;
        if (first) {
          first = false;
          return decode(trace.initial);
        }
        // An attachment asks for more only once it has drawn what it was given;
        // the view's idle() waits for input alone.
        screenDrawn();
        return new Promise((resolve) => {
          receive = resolve;
        });
      },
      send: async (bytes) => {
        if (closed) throw new Error("the fixture attachment is closed");
        const record = document.createElement("li");
        record.textContent = encode(bytes);
        this.#frames.append(record);
      },
      close() {
        closed = true;
        receive?.(undefined);
      },
    };
    const view = new TerminalView(channel);
    if (this.#palette) view.palette = this.#palette;
    this.#view = view;
    this.#stage.replaceChildren(view.element);
    view.focus();
    void Promise.all([view.ready, drawn])
      .then(() => this.#settled())
      .then(() => {
        if (this.#view !== view) return;
        this.#state.textContent = "connected";
        this.dataset.liveReady = "true";
      });
    void view.done.then((reason) => {
      if (this.#view !== view || !reason) return;
      this.#state.textContent = reason;
      this.dataset.liveReady = "error";
    });
  }
}

if (!customElements.get("adroit-terminal-live-fixture"))
  customElements.define("adroit-terminal-live-fixture", LiveFixture);
