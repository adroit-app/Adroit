// How fast the window reacts to its user: how long each thing done took until
// the frame that shows it, told to the machine now and then.

/** The times one kind of reaction took, in milliseconds, as the `metrics` stream takes them. */
export interface Measured {
  /** What was done, by a name this file or the keys have for it; never what was typed or opened. */
  what: string;
  /** Whether an agent worked meanwhile. */
  busy: boolean;
  /** From what the user did until the frame that shows it. */
  shown: number[];
  /** The part of each spent working rather than waiting for the frame. */
  work?: number[];
}

/** The most times kept between two tellings; what comes after them is dropped. */
const MOST = 5000;

/** The times taken since they were last told. */
export class Taken {
  readonly #kinds = new Map<string, Measured>();
  #count = 0;

  add(what: string, busy: boolean, shown: number, work?: number): void {
    if (this.#count >= MOST) return;
    this.#count++;
    const key = `${busy} ${what}`;
    let kind = this.#kinds.get(key);
    if (!kind) {
      kind = { what, busy, shown: [] };
      this.#kinds.set(key, kind);
    }
    kind.shown.push(whole(shown));
    if (work !== undefined) {
      kind.work ??= [];
      kind.work.push(whole(work));
    }
  }

  /** Everything taken, which is then forgotten here. */
  take(): Measured[] {
    const all = [...this.#kinds.values()];
    this.#kinds.clear();
    this.#count = 0;
    return all;
  }
}

function whole(ms: number): number {
  return Math.max(0, Math.round(ms));
}

/** What a click on each part does, the innermost first. */
const CLICKS: readonly (readonly [selector: string, what: string])[] = [
  ["dialog", "dialog.click"],
  [".context-menu", "menu.click"],
  [".content-tab-close", "tab.close"],
  [".content-tab", "tab.show"],
  [".content-action", "pane.click"],
  [".panel-tab", "details.tab"],
  [".sidebar .list-row.session", "session.open"],
  [".sidebar .list-row.terminal", "terminal.open"],
  [".sidebar", "tree.click"],
  [".details", "details.click"],
  [".header", "header.click"],
  ["adroit-chat", "chat.click"],
];

/** What the click on `target` is called. */
export function clicked(target: Pick<Element, "closest">): string {
  return CLICKS.find(([selector]) => target.closest(selector) !== null)?.[1] ?? "click";
}

export interface ReactionParts {
  /** Whether an agent works now. */
  busy(): boolean;
  /** Keeps what was measured; what it cannot keep is lost, as nobody waits for it. */
  tell(measured: Measured[]): Promise<unknown>;
  /** Ends the measuring. */
  signal?: AbortSignal;
  /** How often what was measured is told, in milliseconds. */
  every?: number;
}

export interface Reactions {
  /** Says that what is being handled now runs `action`. */
  does(action: string): void;
}

interface Doing {
  what: string | undefined;
  /** Whether the name stays, as what comes next is another act shown by the same frame. */
  named: boolean;
  /** When the user did it, by the clock of events. */
  at: number;
  /** Whether an agent worked as it was done. */
  busy: boolean;
  /** The work of handling it so far, and of what else its frame shows. */
  work: number;
  /** What is being handled of it now, and since when. */
  handling: number;
  since: number;
}

/** A frame waited for longer than this is one the system held back. */
const HELD_BACK_MS = 10_000;
const TELL_MS = 60_000;
/** Frames drawn while agents work are looked at this often, and so many of them. */
const FRAMES_MS = 10_000;
const FRAMES = 20;

/** Measures how fast the window reacts, for as long as `parts` says. */
export function followReactions(parts: ReactionParts): Reactions {
  const taken = new Taken();
  const { signal } = parts;
  let current: Doing | undefined;
  let framed: Doing | undefined;
  // A window out of sight draws nothing, so what waits then says nothing of its speed.
  let hidden = 0;

  const begin = (at: number, what?: string): void => {
    // One frame shows whatever was done before it, which its first act waited longest for.
    const first = framed === undefined;
    const doing: Doing = framed ?? {
      what,
      named: false,
      at,
      busy: parts.busy(),
      work: 0,
      handling: 0,
      since: 0,
    };
    framed = doing;
    if (!first && doing.what !== undefined) doing.named = true;
    doing.what ??= what;
    current = doing;
    if (doing.handling++ === 0) doing.since = performance.now();
    after(() => {
      if (--doing.handling > 0) return;
      if (framed === doing) doing.work += performance.now() - doing.since;
      if (current === doing) current = undefined;
    });
    if (!first) return;
    const seen = hidden;
    requestAnimationFrame(() => {
      const drawing = performance.now();
      if (doing.handling > 0) doing.work += drawing - doing.since;
      if (framed === doing) framed = undefined;
      if (current === doing) current = undefined;
      after(() => {
        const done = performance.now();
        const shown = done - doing.at;
        const work = doing.work + (done - drawing);
        if (doing.what === undefined || hidden !== seen || shown - work > HELD_BACK_MS) return;
        taken.add(doing.what, doing.busy || parts.busy(), shown, work);
      });
    });
  };

  const heard = { capture: true, passive: true, ...(signal ? { signal } : {}) };
  addEventListener(
    "keydown",
    (event) => {
      begin(event.timeStamp, document.querySelector("dialog[open]") ? "dialog.key" : undefined);
    },
    heard,
  );
  addEventListener(
    "input",
    (event) => {
      // What is written to a terminal shows once the program in it answers.
      const field = event.composedPath()[0];
      if (field instanceof Element && field.matches(".term-input")) return;
      const what = document.querySelector("dialog[open]") ? "dialog.type" : "type";
      // Pasted from a menu or put in by an input method, no key told of it.
      if (current === undefined) begin(event.timeStamp, what);
      else if (current.what === undefined || current.what === "dialog.key") current.what = what;
    },
    heard,
  );
  addEventListener(
    "click",
    (event) => {
      const target = event.composedPath()[0];
      begin(event.timeStamp, target instanceof Element ? clicked(outermost(target)) : "click");
    },
    heard,
  );
  addEventListener(
    "pointermove",
    (event) => {
      if (event.buttons === 0 || !(event.target instanceof Element)) return;
      if (event.target.closest('[role="separator"]')) begin(event.timeStamp, "drag");
    },
    heard,
  );

  const looking = setInterval(() => {
    if (!document.hidden && parts.busy()) lookAtFrames(taken, parts, () => hidden);
  }, FRAMES_MS);
  const tell = () => {
    const measured = taken.take();
    if (measured.length > 0) void parts.tell(measured).catch(() => {});
  };
  const telling = setInterval(tell, parts.every ?? TELL_MS);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) return;
      hidden++;
      current = framed = undefined;
      tell();
    },
    heard,
  );
  signal?.addEventListener("abort", () => {
    clearInterval(looking);
    clearInterval(telling);
  });
  return {
    does(action) {
      // Chosen in the system's menu, or by a key the menu took, no event told of it.
      if (current === undefined) begin(performance.now(), action);
      else if (!current.named) current.what = action;
      if (current !== undefined) current.named = true;
    },
  };
}

function lookAtFrames(taken: Taken, parts: ReactionParts, hidden: () => number): void {
  const seen = hidden();
  let last: number | undefined;
  let left = FRAMES;
  const next = (now: number) => {
    if (hidden() !== seen) return;
    if (last !== undefined) taken.add("frame", parts.busy(), now - last);
    last = now;
    if (left-- > 0) requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

/** Runs `then` once the page is done with what it is at, and has drawn it when it draws. */
function after(then: () => void): void {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    then();
  };
  channel.port2.postMessage(undefined);
}

/** The element of the page `inner` is drawn in, out of every shadow root. */
function outermost(inner: Element): Element {
  let element = inner;
  for (let root = element.getRootNode(); root instanceof ShadowRoot; root = element.getRootNode())
    element = root.host;
  return element;
}
