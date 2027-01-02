// The page's frame, laid out as Adroit's window is: a header over the tree of
// sessions, the content, and the details of what the content shows, each a
// panel of its own, the sides resizable and each able to be put away.

import { element } from "./dom.ts";
import { type FocusMode, focusMode } from "./focus-mode.ts";
import { type IconName, icon } from "./icons.ts";
import { keyGlyphs } from "./key-glyph.ts";
import { type Action, type Area, hints, keysOf, sendKey } from "./keys.ts";
import { bindPhoneChatPan } from "./phone-chat-pan.ts";
import { bindPinch, CHAT_SCALES, keepChatScale, keptChatScale, pinched } from "./pinch.ts";
import { bindSideSwipe } from "./side-swipe.ts";
import { NARROW_QUERY, onNarrow, type Side, toggled } from "./sides.ts";
import { modeTip, status } from "./status-line.ts";
import type { SessionState } from "./tree-rows.ts";
import type { MenuEntry } from "./window-menu.ts";

export type { Side } from "./sides.ts";

export interface Crumb {
  icon: IconName;
  text: string;
  title?: string;
  mono?: boolean;
}

/** A window's bar, as a view fills it in. */
export interface Winbar {
  /** Drawn before the name: how the view stands. */
  mark?: HTMLElement;
  name: string;
  /** Gives the name typed in place of the old one; renaming is offered only with it. */
  rename?(name: string): void;
  /** Drawn after the name, for a state the view is in for a while. */
  extra?: readonly HTMLElement[];
  /** What the window's menu offers of the view, before what it offers of the window. */
  menu?(): MenuEntry[];
}

export interface WinbarHandle {
  /** Writes the name in place, as a double click on it does. */
  rename(): void;
}

export interface Shell {
  element: HTMLElement;
  sidebar: HTMLElement;
  center: HTMLElement;
  /** The details of what the content shows. */
  details: HTMLElement;
  /** What the details show while the content describes nothing. */
  detailsIdle: HTMLElement;
  /** The foot of the details, shown whatever they describe. */
  detailsFoot: HTMLElement;
  /** The header's link to the settings, of the machine the window is on. */
  settings: HTMLAnchorElement;
  /** Says where the content is, after the machine. */
  crumbs(parts: Crumb[]): void;
  /** Says how many sessions wait on the user, and how many are working. */
  standing(counts: { waiting: number; working: number }): void;
  /** Says in the header which machines' servers are restarting, until none is named. */
  restarting(machines: readonly string[]): void;
  /**
   * Shows a side, or puts it away; `undefined` turns it over. What the user
   * chose is remembered; what the page does for a narrow screen is not.
   */
  toggle(side: Side, shown?: boolean, remember?: boolean): void;
  /** Whether the content describes something, which the details then show. */
  describes(on: boolean): void;
  /** Whether the details describe the machine the tree is on, over what the content describes. */
  selects(on: boolean): void;
  /** The content is visible without a side panel or modal over it. */
  contentVisible(): boolean;
  /** Says at the foot where the keys are and what they do there, and the keys typed so far. */
  keysAt(area: Area, pending?: string, focused?: FocusMode): void;
  /**
   * What the bar of the window showing this says, where the content is shown
   * in a window of its own: how its view stands, its name, and what its menu
   * offers. The window's own name is drawn until a view says one.
   */
  winbar?(bar: Winbar): WinbarHandle;
}

/** What remembers the sides' widths and whether they are shown. */
export type Keep = Pick<Storage, "getItem" | "setItem">;

const WIDTH = { sidebar: 280, details: 360 } as const;
const MIN = 180;

/** Whether the screen is narrow, and word when that changes; `matchMedia` gives one. */
export type Narrow = Pick<MediaQueryList, "matches" | "addEventListener">;

/** The tabs `details` has to choose between, in their order. */
export function detailsTabs(details: HTMLElement): HTMLButtonElement[] {
  return [
    ...(details
      .querySelector(".panel-tabs")
      ?.querySelectorAll<HTMLButtonElement>(":scope > .panel-tab:not([hidden])") ?? []),
  ];
}

export function shell(keep?: Keep, narrow: Narrow = matchMedia(NARROW_QUERY)): Shell {
  const crumbs = element("div", { className: "header-crumbs" });
  const chips = element("div", { className: "header-chips" });
  const restarts = element("div", { className: "header-chips header-restarts", role: "status" });
  const toggles = {
    sidebar: paneToggle("layout-sidebar", "Show or hide the tree", "tree.toggle"),
    details: paneToggle("layout-sidebar-right", "Show or hide the details", "details.toggle"),
  };
  const settings = element(
    "a",
    { className: "pane-toggle", href: "#/settings", title: "Settings", ariaLabel: "Settings" },
    icon("settings", 16),
  );
  keyed(settings, "Settings", "settings.open");
  const header = element(
    "header",
    { className: "header" },
    toggles.sidebar,
    crumbs,
    element("span", { className: "flex-spacer" }),
    restarts,
    chips,
    settings,
    toggles.details,
  );
  const sidebar = element("aside", { className: "app-panel sidebar" });
  const center = element("section", { className: "app-panel center-panel" });
  const own = element("div", { className: "details-own" });
  const idle = element("div", { className: "details-idle" });
  const foot = element("div", { className: "details-foot" });
  const details = element("aside", { className: "app-panel details" }, own, idle, foot);
  const scrim = element("button", {
    type: "button",
    className: "panel-scrim",
    ariaLabel: "Close side panel",
    tabIndex: -1,
    hidden: true,
  });
  const body = element(
    "div",
    { className: "app-body" },
    scrim,
    sidebar,
    splitter(sidebar, "sidebar", 1),
    center,
    splitter(details, "details", -1),
    details,
  );
  const mode = element("span", { className: "mode-chip normal" }, "NORMAL");
  const keyList = element("span", { className: "kbd-list" });
  const said = element("span", { className: "footer-status" });
  const copySaid = element(
    "button",
    { type: "button", className: "footer-copy", title: "Copy", ariaLabel: "Copy what was said" },
    icon("copy", 13),
  );
  copySaid.addEventListener("click", () => {
    void navigator.clipboard.writeText(said.textContent ?? "").catch(() => {});
  });
  status.follow((text) => {
    said.textContent = text ?? "";
    said.title = text ?? "";
    said.hidden = text === undefined;
    copySaid.hidden = text === undefined;
  });
  const footer = element(
    "footer",
    { className: "footer" },
    mode,
    said,
    copySaid,
    element("span", { className: "flex-spacer" }),
    keyList,
  );
  bindPhoneChatPan(center, narrow);
  bindSideSwipe(details, narrow, (step) => {
    const tabs = detailsTabs(details);
    const next = tabs[tabs.findIndex((tab) => tab.ariaSelected === "true") + step];
    next?.click();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  center.tabIndex = -1;
  details.tabIndex = -1;
  const app = element("div", { className: "app" }, header, body, footer);
  const sizeChat = (scale: number | undefined) => {
    if (scale !== undefined) app.style.setProperty("--chat-scale", String(scale));
  };
  if (keep) sizeChat(keptChatScale(keep));
  bindPinch(center, (event) => {
    const chat = event.target instanceof Element ? event.target.closest("adroit-chat") : null;
    const viewing = event
      .composedPath()
      .some((node) => node instanceof Element && node.localName === "adroit-image-viewer");
    if (!narrow.matches || !chat || viewing) return undefined;
    const from = Number(getComputedStyle(chat).getPropertyValue("--adroit-chat-font-scale")) || 1;
    let scale = from;
    return {
      to(factor) {
        scale = pinched(from, factor, CHAT_SCALES);
        sizeChat(scale);
      },
      end() {
        if (keep && scale !== from) keepChatScale(keep, scale);
      },
    };
  });
  let describing = false;
  let selecting = false;
  let shown = {
    sidebar: keep?.getItem("adroit.sidebar") !== "hidden",
    details: keep?.getItem("adroit.details") !== "hidden",
  };
  let wideShown = { ...shown };
  if (narrow.matches) shown = onNarrow(shown);
  narrow.addEventListener("change", () => {
    shown = narrow.matches ? onNarrow(shown) : { ...wideShown };
    draw();
  });
  scrim.addEventListener("click", () => {
    shown = onNarrow(shown);
    draw();
  });
  const draw = () => {
    for (const side of ["sidebar", "details"] as const) {
      app.classList.toggle(`no-${side}`, !shown[side]);
      toggles[side].classList.toggle("on", shown[side]);
      toggles[side].setAttribute("aria-pressed", String(shown[side]));
    }
    scrim.hidden = !narrow.matches || (!shown.sidebar && !shown.details);
    own.hidden = !describing || selecting;
    idle.hidden = describing && !selecting;
    app.dispatchEvent(new Event("contentvisibilitychange"));
  };
  for (const side of ["sidebar", "details"] as const) {
    const width = Number(keep?.getItem(`adroit.${side}.width`));
    (side === "sidebar" ? sidebar : details).style.setProperty(
      "--panel-width",
      `${width >= MIN ? width : WIDTH[side]}px`,
    );
    toggles[side].addEventListener("click", () => made.toggle(side));
  }

  function splitter(panel: HTMLElement, side: Side, sign: 1 | -1): HTMLElement {
    const bar = element("div", { className: `panel-splitter ${side}-splitter`, role: "separator" });
    bar.addEventListener("pointerdown", (down) => {
      down.preventDefault();
      bar.setPointerCapture(down.pointerId);
      body.classList.add("dragging");
      const from = panel.getBoundingClientRect().width;
      const move = (event: PointerEvent) => {
        const width = Math.max(MIN, Math.round(from + sign * (event.clientX - down.clientX)));
        panel.style.setProperty("--panel-width", `${width}px`);
      };
      const drag = new AbortController();
      const up = () => {
        drag.abort();
        body.classList.remove("dragging");
        keep?.setItem(
          `adroit.${side}.width`,
          String(Math.round(panel.getBoundingClientRect().width)),
        );
      };
      bar.addEventListener("pointermove", move, { signal: drag.signal });
      bar.addEventListener("pointerup", up, { signal: drag.signal });
      bar.addEventListener("pointercancel", up, { signal: drag.signal });
    });
    return bar;
  }

  const made: Shell = {
    settings,
    element: app,
    sidebar,
    center,
    details: own,
    detailsIdle: idle,
    detailsFoot: foot,
    crumbs(parts) {
      crumbs.replaceChildren();
      parts.forEach((part, index) => {
        if (index > 0)
          crumbs.append(
            element("span", { className: "header-crumbs-sep" }, icon("chevron-right", 12)),
          );
        const item = element(
          "span",
          {
            className: `header-crumbs-item${part.mono ? " header-crumbs-path" : ""}${index === 0 ? " header-crumbs-environment" : ""}`,
          },
          icon(part.icon, 14),
          element("span", { className: "header-crumbs-text" }, part.text),
        );
        if (part.title !== undefined) item.title = part.title;
        crumbs.append(item);
      });
    },
    standing({ waiting, working }) {
      chips.replaceChildren();
      if (waiting > 0)
        chips.append(
          element(
            "span",
            { className: "header-chip wait", title: `${waiting} waiting on you` },
            glyph("wait", 12),
            String(waiting),
            element("span", { className: "chip-words" }, " waiting"),
          ),
        );
      if (working > 0)
        chips.append(
          element(
            "span",
            { className: "header-chip", title: `${working} working` },
            glyph("run", 12),
            String(working),
            element("span", { className: "chip-words" }, " working"),
          ),
        );
    },
    restarting(machines) {
      restarts.replaceChildren();
      const [first] = machines;
      if (first === undefined) return;
      restarts.append(
        element(
          "span",
          { className: "header-chip", title: `Restarting the server of ${machines.join(", ")}` },
          glyph("run", 12),
          "Restarting",
          element(
            "span",
            { className: "header-chip-name" },
            machines.length === 1 ? first : `${machines.length} servers`,
          ),
        ),
      );
    },
    toggle(side, on, remember = true) {
      shown = toggled(shown, side, on, narrow?.matches ?? false);
      // Only the side asked about: one a narrow screen put away stays as chosen.
      if (remember && !narrow.matches) {
        wideShown = { ...shown };
        keep?.setItem(`adroit.${side}`, shown[side] ? "shown" : "hidden");
      }
      draw();
    },
    contentVisible() {
      if (document.querySelector("dialog[open]")) return false;
      const content = center.getBoundingClientRect();
      if (content.width === 0 || content.height === 0) return false;
      return [sidebar, details].every((pane) => {
        const side = pane.getBoundingClientRect();
        return (
          side.width === 0 ||
          side.height === 0 ||
          side.right <= content.left ||
          side.left >= content.right ||
          side.bottom <= content.top ||
          side.top >= content.bottom
        );
      });
    },
    describes(on) {
      describing = on;
      draw();
    },
    selects(on) {
      selecting = on;
      draw();
    },
    keysAt(area, pending, focused) {
      const [name, kind] =
        pending !== undefined
          ? [pending, "cmd"]
          : [(focused ?? focusMode(area)).name, (focused ?? focusMode(area)).kind];
      mode.textContent = name;
      mode.className = `mode-chip ${kind}`;
      mode.title = modeTip(name, MAC);
      keyList.replaceChildren(
        ...hints(area, MAC).map((hint) =>
          element(
            "span",
            { className: "kbd-hint" },
            ...hint.keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
            ` ${hint.does}`,
          ),
        ),
      );
    },
  };
  draw();
  made.keysAt("content");
  return made;
}

function paneToggle(name: IconName, title: string, action: Action): HTMLButtonElement {
  const button = element(
    "button",
    { type: "button", className: "pane-toggle", title, ariaLabel: title },
    icon(name, 16),
  );
  keyed(button, title, action);
  return button;
}

/** Names in `button`'s tooltip the keys that do what it does, as they are bound when it is pointed at. */
function keyed(button: HTMLElement, title: string, action: Action): void {
  const name = () => {
    const keys = keysOf(action);
    button.title =
      keys === undefined ? title : `${title} (${keys.split(" ").map(shownKey).join(" ")})`;
  };
  button.addEventListener("pointerenter", name);
  button.addEventListener("focus", name);
  name();
}

/** How a session stands, drawn as Adroit marks it, and whether its last turn is `unread`. */
export function glyph(state: SessionState, size = 14, unread = false): HTMLElement {
  const [name, words] = GLYPHS[state];
  return element(
    "span",
    {
      className: `state-glyph ${state}${unread ? " unread" : ""}`,
      title: unread && ["done", "fail", "sleep"].includes(state) ? `${words}, unread` : words,
    },
    icon(name, size),
  );
}

/** A shape of its own for each, so none is told by its colour alone. */
const GLYPHS: Record<SessionState, [IconName, string]> = {
  wait: ["bell-filled", "Waiting on you"],
  run: ["loader", "Working"],
  background: ["activity", "Running in background"],
  delegating: ["hierarchy", "Children working"],
  idle: ["point-filled", "Idle"],
  sleep: ["moon-filled", "Sleeping; send a prompt to wake"],
  stopped: ["player-stop-filled", "Stopped; continue to resume"],
  start: ["dots", "Starting"],
  done: ["circle-check-filled", "Completed"],
  suspended: ["player-pause-filled", "Interrupted; continue to resume"],
  fail: ["alert-triangle-filled", "Failed"],
  moved: ["arrow-forward-up", "Released to be continued elsewhere"],
};

/** Whether this computer's keyboard has Command, which `Mod` then is. */
export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The key a prompt sends with on this computer. */
export const SEND_KEY = sendKey(MAC);

/** A key as this computer's keyboard writes it: `Mod` is Command on macOS. */
export function shownKey(key: string): string {
  return keyGlyphs(key.replace(/^Mod\+/, MAC ? "Cmd+" : "Ctrl+Shift+"));
}
