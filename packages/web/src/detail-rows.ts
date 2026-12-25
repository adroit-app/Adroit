// The rows the details panel lists things in: each a mark, what it is, what
// it says and its facts, with buttons shown while the pointer or the keys
// are on it, and more opened under it in place. Rows are kept by key from
// one drawing to the next, so that one that changes every second is still
// there when the press on it ends, and what was opened stays open.

import "./detail-rows.css";
import { type Choice, showContextMenu } from "./context-menu.ts";
import { askedWhere, element, type OpenWhere, shiftSelectsNothing } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";

export type Tone = "run" | "done" | "fail" | "wait" | "coord";

export interface RowAct {
  icon: IconName;
  title: string;
  /** `where` is where the press asks for what it opens. */
  run(button: HTMLElement, where: OpenWhere): void;
}

export interface RowShown {
  mark: IconName;
  tone?: Tone;
  title: string;
  /** Drawn as a program's own words. */
  mono?: boolean;
  /** Where the row leads: its title is then a link over the whole of it. */
  href?: string;
  /** Drawn as of less account than its neighbours. */
  quiet?: boolean;
  /** Takes a second line rather than end in an ellipsis. */
  two?: boolean;
  says?: string | null;
  saysTone?: Tone;
  /** Short facts at the end, where the buttons go over. */
  end?: readonly (string | { icon: IconName; title: string } | { text: string; tone: Tone })[];
  acts?: readonly RowAct[];
  /** The one thing to do now, said in words in place of the facts and the buttons. */
  urges?: { label: string; icon: IconName; run(): void };
  /** The one being read. */
  reading?: boolean;
  /** Pressed, it does this; a row that opens has none. */
  press?(): void;
  /** What it opens to; `content` says when that is to be drawn anew. */
  opens?: { content: string; draw(): Node[]; opened?(open: boolean): void };
  /** What stands under it, along a line, folded by the mark. */
  under?: readonly KeyedRow[];
  /** Starts with what is under it folded. */
  folded?: boolean;
}

export interface KeyedRow {
  key: string;
  shown: RowShown;
}

let ids = 0;

class DetailRow {
  readonly element = element("div", { className: "detail-item" });
  readonly #line = element("div", { className: "detail-row" });
  readonly #mark = element("span", { className: "detail-mark" });
  readonly #fold = element("button", { type: "button", className: "detail-mark detail-fold" });
  readonly #title = element("span", { className: "detail-title" });
  readonly #says = element("span", { className: "detail-says" });
  readonly #end = element("span", { className: "detail-end" });
  readonly #acts = element("span", { className: "detail-acts" });
  readonly #open = element("div", { className: "detail-open", hidden: true });
  #under: DetailRows | undefined;
  #shown: RowShown;
  #folded: boolean;
  #content: string | undefined;
  #drawn: Partial<Record<"mark" | "title" | "end" | "acts", string>> = {};

  constructor(shown: RowShown) {
    this.#shown = shown;
    this.#folded = shown.folded === true;
    this.#open.id = `detail-open-${++ids}`;
    this.#line.append(
      this.#mark,
      element("div", { className: "detail-words" }, this.#title, this.#says),
      this.#end,
      this.#acts,
    );
    this.element.append(this.#line);
    shiftSelectsNothing(this.#acts, "button");
    this.#line.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("button, a") !== null) return;
      this.#press();
    });
    this.#line.addEventListener("keydown", (event) => {
      if (event.target !== this.#line || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      this.#press();
    });
    this.#fold.addEventListener("click", () => {
      this.#folded = !this.#folded;
      this.update(this.#shown);
    });
    this.update(shown);
  }

  #press(): void {
    const { opens, press } = this.#shown;
    if (!opens) {
      press?.();
      return;
    }
    this.#open.hidden = !this.#open.hidden;
    this.#drawOpen();
    opens.opened?.(!this.#open.hidden);
  }

  #drawOpen(): void {
    const { opens } = this.#shown;
    const open = opens !== undefined && !this.#open.hidden;
    if (opens) {
      if (!this.#open.isConnected) this.#line.after(this.#open);
      this.#line.ariaExpanded = String(open);
    } else {
      this.#open.remove();
      this.#open.hidden = true;
      this.#line.ariaExpanded = null;
    }
    this.#line.classList.toggle("opened", open);
    if (!open || this.#content === opens.content) return;
    this.#content = opens.content;
    this.#open.replaceChildren(...opens.draw());
  }

  update(shown: RowShown): void {
    this.#shown = shown;
    const under = shown.under ?? [];
    this.#changed("mark", `${shown.mark} ${shown.tone} ${under.length > 0} ${this.#folded}`, () => {
      const mark = under.length > 0 ? this.#fold : this.#mark;
      mark.className = `detail-mark${under.length > 0 ? " detail-fold" : ""} ${shown.tone ?? ""}`;
      mark.replaceChildren(
        icon(under.length === 0 ? shown.mark : this.#folded ? "chevron-right" : "chevron-down", 13),
      );
      this.#line.firstElementChild?.replaceWith(mark);
    });
    const said = this.#folded ? "Show what is under it" : "Hide what is under it";
    this.#fold.ariaExpanded = String(!this.#folded);
    this.#fold.title = said;
    this.#fold.ariaLabel = said;
    this.#changed("title", JSON.stringify([shown.title, shown.href]), () => {
      this.#title.replaceChildren(
        shown.href === undefined
          ? shown.title
          : element(
              "a",
              { href: shown.href, target: "_blank", rel: "noopener noreferrer" },
              shown.title,
            ),
      );
    });
    this.#title.title = shown.href ?? shown.title;
    this.#title.classList.toggle("mono", shown.mono === true);
    this.#title.classList.toggle("two", shown.two === true);
    this.#title.classList.toggle("quiet", shown.quiet === true);
    const says = shown.says ?? "";
    if (this.#says.textContent !== says) this.#says.textContent = says;
    this.#says.hidden = says === "";
    this.#says.className = `detail-says ${shown.saysTone ?? ""}`;
    const end = shown.urges ? [] : (shown.end ?? []);
    this.#changed("end", JSON.stringify([end, shown.urges?.label]), () => {
      this.#end.replaceChildren(
        ...(shown.urges ? [this.#urge(shown.urges.icon, shown.urges.label)] : []),
        ...end.map((part) =>
          typeof part === "string"
            ? element("span", {}, part)
            : "text" in part
              ? element("span", { className: part.tone }, part.text)
              : element("span", { title: part.title, ariaLabel: part.title }, icon(part.icon, 12)),
        ),
      );
    });
    const acts = shown.urges ? [] : (shown.acts ?? []);
    this.#changed("acts", JSON.stringify(acts.map((act) => [act.icon, act.title])), () => {
      this.#acts.replaceChildren(
        ...acts.map((act, at) => {
          const button = element(
            "button",
            {
              type: "button",
              className: "icon-button",
              title: act.title,
              ariaLabel: act.title,
            },
            icon(act.icon, 13),
          );
          // What it does is looked up when pressed: the row outlives what it was drawn with.
          button.addEventListener("click", (event) =>
            this.#shown.acts?.[at]?.run(button, askedWhere(event)),
          );
          return button;
        }),
      );
      this.#acts.hidden = acts.length === 0;
    });
    const pressed = shown.opens !== undefined || shown.press !== undefined;
    this.#line.classList.toggle("pressed", pressed || shown.href !== undefined);
    this.#line.classList.toggle("reading", shown.reading === true);
    this.#line.ariaCurrent = shown.reading ? "true" : null;
    this.#line.role = pressed ? "button" : null;
    if (pressed) this.#line.tabIndex = 0;
    else this.#line.removeAttribute("tabindex");
    this.#drawOpen();
    if (under.length === 0) {
      this.#under?.element.remove();
      this.#under = undefined;
      return;
    }
    if (!this.#under) {
      this.#under = new DetailRows();
      this.#under.element.classList.add("detail-under");
      this.element.append(this.#under.element);
    }
    this.#under.element.hidden = this.#folded;
    this.#under.draw(under);
  }

  #urge(name: IconName, label: string): HTMLElement {
    const button = element(
      "button",
      { type: "button", className: "detail-urge" },
      icon(name, 12),
      label,
    );
    button.addEventListener("click", () => this.#shown.urges?.run());
    return button;
  }

  #changed(part: "mark" | "title" | "end" | "acts", now: string, draw: () => void): void {
    if (this.#drawn[part] === now) return;
    this.#drawn[part] = now;
    draw();
  }
}

/** Rows drawn again and again, each kept by its key. */
export class DetailRows {
  readonly element = element("div", { className: "detail-rows" });
  readonly #rows = new Map<string, DetailRow>();

  draw(rows: readonly KeyedRow[]): void {
    const keys = new Set(rows.map((one) => one.key));
    for (const [key, row] of this.#rows) {
      if (keys.has(key)) continue;
      row.element.remove();
      this.#rows.delete(key);
    }
    rows.forEach(({ key, shown }, at) => {
      let row = this.#rows.get(key);
      if (row) row.update(shown);
      else {
        row = new DetailRow(shown);
        this.#rows.set(key, row);
      }
      // Moved only when out of place: taken out of the page, a row loses its focus.
      const there = this.element.children[at];
      if (there !== row.element) this.element.insertBefore(row.element, there ?? null);
    });
  }
}

/** Rows under a heading that counts them, or under none, or nothing while there are none. */
export class DetailSection {
  readonly element: HTMLElement;
  readonly #count = element("span", { className: "detail-count" });
  readonly #rows = new DetailRows();
  readonly #more = element("button", { type: "button", className: "detail-more" });
  #all: readonly KeyedRow[] = [];
  #whole = false;

  /** `most` rows are drawn, the rest offered. */
  constructor(
    title: string | null,
    readonly most = Number.POSITIVE_INFINITY,
    ...acts: HTMLElement[]
  ) {
    this.element = element(
      "section",
      { className: "detail-section", hidden: true, ariaLabel: title },
      ...(title === null
        ? []
        : [
            element(
              "div",
              { className: "detail-head" },
              element("h4", {}, title),
              this.#count,
              element("span", { className: "detail-spacer" }),
              ...acts,
            ),
          ]),
      this.#rows.element,
      this.#more,
    );
    this.#more.addEventListener("click", () => {
      this.#whole = !this.#whole;
      this.draw(this.#all);
    });
  }

  draw(rows: readonly KeyedRow[], count = rows.length): void {
    this.#all = rows;
    this.element.hidden = rows.length === 0;
    this.#count.textContent = String(count);
    this.#rows.draw(this.#whole ? rows : rows.slice(0, this.most));
    this.#more.hidden = rows.length <= this.most;
    this.#more.textContent = this.#whole ? "Show fewer" : `Show ${rows.length - this.most} more`;
  }
}

/** Filters over a list, one chosen at a time. */
export function chips<T extends string>(
  names: readonly T[],
  chosen: (name: T) => void,
): HTMLElement {
  const bar = element("div", { className: "detail-chips", role: "group" });
  const buttons = names.map((name, at) => {
    const button = element(
      "button",
      { type: "button", className: "detail-chip", ariaPressed: String(at === 0) },
      name,
    );
    button.addEventListener("click", () => {
      for (const one of buttons) one.ariaPressed = String(one === button);
      chosen(name);
    });
    return button;
  });
  bar.append(...buttons);
  return bar;
}

/** A field that narrows a list by what is typed in it. */
export function findField(placeholder: string, typed: (text: string) => void): HTMLElement {
  const input = element("input", {
    type: "search",
    className: "filter-field-input",
    placeholder,
    ariaLabel: placeholder,
    spellcheck: false,
  });
  input.addEventListener("input", () => typed(input.value.trim().toLowerCase()));
  return element("label", { className: "filter-field" }, icon("search", 13), input);
}

export function openHeading(text: string): HTMLElement {
  return element("h5", {}, text);
}

export function openWords(text: string): HTMLElement {
  return element("p", {}, text);
}

export function openFacts(...pairs: readonly [string, string | Node][]): HTMLElement {
  return element(
    "dl",
    { className: "detail-facts" },
    ...pairs.flatMap(([key, value]) => [element("dt", {}, key), element("dd", {}, value)]),
  );
}

/** A `…` button that offers `choices` as they are when it is pressed. */
export function moreAct(choices: () => readonly Choice[]): RowAct {
  return {
    icon: "dots",
    title: "More",
    run(button) {
      const at = button.getBoundingClientRect();
      showContextMenu(at.left, at.bottom + 4, choices());
    },
  };
}
