// A web page in one of the content's panes: its address and steps, over what draws it.

import "./web-page.css";
import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { isLocal, pageAddress } from "./page-address.ts";
import type { MenuEntry } from "./window-menu.ts";

/** What a drawn page tells of itself; its addresses are those its machine knows. */
export interface PageHeard {
  at(url: string, loading: boolean): void;
  titled(title: string): void;
  /** The page asks for `url` in a tab of its own. */
  opens(url: string): void;
  failed(reason: string): void;
  /** What the page led to was not opened, and the page stays. */
  refused(reason: string): void;
}

/** A page as it is drawn. */
export interface DrawnPage {
  readonly element: HTMLElement;
  go(url: string): void;
  step(step: "back" | "forward" | "again"): void;
  focus(): void;
  close(): void;
}

export type DrawPage = (url: string, heard: PageHeard) => DrawnPage;

export interface PageParts {
  url: string;
  /** What the machine is called. */
  machine: string;
  /** Told where the page is now, and its title. */
  moved(now: { url: string; title?: string }): void;
  /** Opens `url` of the same machine in a tab of its own, as the page asked. */
  opens(url: string): void;
  /** Whether the system's browser reaches `url` by itself. */
  reaches(url: string): boolean;
  browse(url: string): void;
}

export interface PageView {
  readonly element: HTMLElement;
  /** What the pane's menu offers of it. */
  menu(): MenuEntry[];
  focus(): void;
  /** Told its machine is linked again. */
  relinked(): void;
  close(): void;
}

export function pageView(parts: PageParts, draw: DrawPage): PageView {
  let url = parts.url;
  let title: string | undefined;
  let whole = false;

  const button = (name: IconName, label: string, run: () => void) => {
    const one = element(
      "button",
      { type: "button", className: "icon-button", title: label, ariaLabel: label },
      icon(name, 14),
    );
    one.addEventListener("click", run);
    return one;
  };
  const field = element("input", {
    type: "text",
    className: "web-page-address",
    ariaLabel: "Address",
    spellcheck: false,
    autocomplete: "off",
  });
  const whose = element("span", { className: "web-page-machine" }, `on ${parts.machine}`);
  const outside = button("external-link", "Open in the browser", () => parts.browse(url));
  const note = element("div", { className: "web-page-note", role: "status", hidden: true });
  const say = (...said: (string | Node)[]) => {
    note.hidden = said.length === 0;
    note.classList.remove("problem");
    note.replaceChildren(...said);
  };
  const shown = () => {
    if (document.activeElement !== field) field.value = url;
    whose.hidden = !isLocal(url);
    outside.hidden = !parts.reaches(url);
  };
  const moved = () => {
    parts.moved({ url, ...(title ? { title } : {}) });
    shown();
  };

  const root = element("div", { className: "web-page" });
  const page = draw(url, {
    at(now, loading) {
      root.classList.toggle("loading", loading);
      whole = !loading;
      if (loading || now !== url) say();
      if (now === url) return;
      url = now;
      title = undefined;
      moved();
    },
    titled(now) {
      title = now || undefined;
      moved();
    },
    opens: parts.opens,
    failed(reason) {
      whole = false;
      root.classList.remove("loading");
      const again = element("button", { type: "button", className: "button" }, "Try again");
      again.addEventListener("click", () => page.step("again"));
      say(element("span", {}, `The page could not be opened: ${reason}`), again);
      note.classList.add("problem");
    },
    refused(reason) {
      say(`The link was not opened: ${reason}`);
      note.classList.add("problem");
    },
  });
  const bar = element(
    "div",
    { className: "web-page-bar" },
    button("arrow-left", "Back", () => page.step("back")),
    button("arrow-right", "Forward", () => page.step("forward")),
    button("refresh", "Load again", () => page.step("again")),
    whose,
    field,
    outside,
  );
  root.append(bar, note, page.element);

  field.addEventListener("focus", () => field.select());
  field.addEventListener("blur", shown);
  field.addEventListener("keydown", (event) => {
    if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    const to = event.key === "Enter" ? pageAddress(field.value) : undefined;
    if (event.key === "Enter" && to === undefined) {
      say("That is no address of a web page.");
      return;
    }
    page.focus();
    if (to === undefined) return shown();
    if (!isLocal(to)) {
      shown();
      parts.browse(to);
      return;
    }
    url = to;
    title = undefined;
    moved();
    say();
    page.go(to);
  });
  shown();
  return {
    element: root,
    menu: () => [
      ...(parts.reaches(url)
        ? [{ label: "Open in the browser", run: () => parts.browse(url) }]
        : []),
      { label: "Copy the address", run: () => void navigator.clipboard.writeText(url) },
    ],
    focus: () => page.focus(),
    relinked() {
      // One under way may have been asked for while there was no link.
      if (!whole) page.step("again");
    },
    close: () => page.close(),
  };
}
