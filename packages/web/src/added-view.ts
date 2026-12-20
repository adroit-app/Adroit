// What extensions add about a subject, drawn the same for every extension:
// its meters, the commands it offers, and the sections of its details.

import { element } from "./dom.ts";
import { gaugesView, web } from "./gauges-view.ts";
import { type IconName, icon } from "./icons.ts";
import { keepLinksInView, readable } from "./markdown.ts";
import { drawnMarkdown } from "./markdown-view.ts";
import { badgeColor, diffLineKind, viewIcon, webLink } from "./view-parts.ts";
import type { Added, CommandReply, Contribution, StartOffer, TreeItem, View } from "./work.ts";

/** Runs the command `id` of `extension` about the subject drawn, with what the item that offers it gave. */
export type RunCommand = (
  extension: string,
  id: string,
  argument?: unknown,
) => Promise<CommandReply>;

/**
 * Shows the user `drawn`, the view a command answered with, under `title`,
 * with the session it offered to start, if any.
 */
export type ShowView = (title: string, drawn: HTMLElement, start?: StartOffer) => void;

export interface AddedView {
  element: HTMLElement;
  /** Draws what `added` holds; hidden while it holds nothing. */
  update(added: readonly Added[]): void;
}

type Of<K extends Contribution["kind"]> = Extract<Contribution, { kind: K }>;

/**
 * What it adds, drawn under `label`.
 * Only the contributions of `kinds` are drawn, so what is added about one
 * subject may be drawn in more than one place.
 */
export function addedView(
  label: string,
  run: RunCommand,
  show: ShowView,
  kinds: readonly Contribution["kind"][] = ["status", "command", "details"],
): AddedView {
  const meters = element("div", { className: "meters" });
  const commands = element("div", { className: "contributed-commands" });
  const note = element("p", { className: "contributed-note", role: "status" });
  const sections = element("div", { className: "contributed-details" });
  const panel = element("section", { className: "contributed", ariaLabel: label });
  panel.append(meters, commands, note, sections);
  panel.hidden = true;
  // Each command's button and each section is kept across updates, so one
  // the user has focused, opened or set running stays so as meters change.
  const buttons = new Map<string, HTMLButtonElement>();
  const shownSections = new Map<string, { element: HTMLElement; view: View }>();
  const command = (extension: string, it: Of<"command">) => {
    const title = it.title ?? it.id;
    const drawn = it.icon === undefined ? undefined : viewIcon(it.icon);
    // Drawn as an icon or as words, a command is a different button.
    const key = `${extension}/${it.id}/${drawn ?? ""}`;
    const kept = buttons.get(key);
    if (kept) {
      if (drawn === undefined) kept.textContent = title;
      kept.title = title;
      kept.ariaLabel = title;
      return kept;
    }
    // A command with an icon the page draws is that icon alone, quietly,
    // beside the extension's meter; any other says its title.
    const button =
      drawn === undefined
        ? element("button", {
            className: "contributed-command",
            type: "button",
            title: `${extension}: ${it.id}`,
            textContent: title,
          })
        : element(
            "button",
            { className: "contributed-command quiet", type: "button", title, ariaLabel: title },
            icon(drawn, 13),
          );
    button.addEventListener("click", (event) => {
      // On a section's heading, the button runs; the section stays as it is.
      if (button.closest("summary")) event.preventDefault();
      void running(button, () => run(extension, it.id), it.title ?? it.id, extension, note);
    });
    buttons.set(key, button);
    return button;
  };
  /**
   * Runs what `act` asks while `button` waits, tells in `said` what it
   * answered, and shows the view it answered with, with a line of its own.
   * A button drawn as an icon turns while it waits; any other says so in words.
   */
  const running = async (
    button: HTMLButtonElement,
    act: () => Promise<CommandReply>,
    title: string,
    extension: string,
    said: HTMLElement,
  ) => {
    button.disabled = true;
    button.ariaBusy = "true";
    said.textContent = button.classList.contains("quiet") ? "" : `${title}…`;
    try {
      const reply = await act();
      if (reply.op === "done") {
        said.textContent = reply.message ?? "";
        if (reply.view !== undefined || reply.start !== undefined) {
          const own = element("p", { className: "contributed-note", role: "status" });
          const drawn =
            reply.view === undefined ? [] : [viewed(reply.view, extension, chooser(own))];
          show(title, element("div", {}, own, ...drawn), reply.start);
        }
      } else said.textContent = reply.reason;
    } catch (error) {
      said.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      button.disabled = false;
      button.ariaBusy = null;
    }
  };
  /** Runs what an item offers, telling in `said` what it answered. */
  const chooser =
    (said: HTMLElement): Choose =>
    (extension, item, button) => {
      const command = item.command;
      if (command !== undefined)
        void running(
          button,
          () => run(extension, command.id, command.argument),
          item.label,
          extension,
          said,
        );
    };
  const choose = chooser(note);
  const section = (extension: string, it: Of<"details">) => {
    const key = `${extension}/${it.id}`;
    const kept = shownSections.get(key);
    if (kept) {
      const head = kept.element.firstElementChild;
      const name = head?.querySelector(".contributed-title-name");
      if (name) name.textContent = it.title;
      if (head && JSON.stringify(kept.view) !== JSON.stringify(it.view)) {
        kept.view = it.view;
        kept.element.replaceChildren(head, viewed(it.view, extension, choose));
      }
      return kept.element;
    }
    const shown = element(
      "section",
      { className: "contributed-section" },
      element(
        "div",
        { className: "contributed-title" },
        element("span", { className: "contributed-title-name" }, it.title),
      ),
      viewed(it.view, extension, choose),
    );
    shownSections.set(key, { element: shown, view: it.view });
    return shown;
  };
  return {
    element: panel,
    update(added) {
      // A command moves into a new meter head, or out of one, which drops the focus.
      const focused = document.activeElement;
      const statuses: HTMLElement[] = [];
      const offered: HTMLElement[] = [];
      const placed: HTMLElement[] = [];
      const details: HTMLElement[] = [];
      for (const { extension, contributions } of added) {
        const own: HTMLElement[] = [];
        const quiet: HTMLElement[] = [];
        const sectioned: HTMLElement[] = [];
        for (const it of contributions)
          if (!kinds.includes(it.kind)) continue;
          else if (it.kind === "status") own.push(meter(extension, it));
          else if (it.kind === "command") {
            const button = command(extension, it);
            (button.classList.contains("quiet") ? quiet : offered).push(button);
          } else sectioned.push(section(extension, it));
        details.push(...sectioned);
        // A kept heading holds the buttons it was last given, which may be gone since.
        for (const kept of sectioned)
          for (const old of kept.querySelectorAll(".contributed-title > .contributed-command"))
            if (!quiet.includes(old as HTMLElement)) old.remove();
        // Beside the extension's last meter, else on its first section's heading.
        const head =
          own.at(-1)?.querySelector(".meter-head") ??
          sectioned[0]?.querySelector(".contributed-title");
        // One already there is left where it is, as moving it starts its turning over.
        if (head) head.append(...quiet.filter((button) => button.parentElement !== head));
        else offered.push(...quiet);
        placed.push(...(head ? quiet : []));
        statuses.push(...own);
      }
      const buttonsShown = [...offered, ...placed];
      forgetOthers(buttons, buttonsShown, (button) => button);
      forgetOthers(shownSections, details, (kept) => kept.element);
      meters.replaceChildren(...statuses);
      if (focused instanceof HTMLButtonElement && buttonsShown.includes(focused)) focused.focus();
      holding(commands, offered);
      holding(sections, details);
      meters.hidden = statuses.length === 0;
      commands.hidden = offered.length === 0;
      sections.hidden = details.length === 0;
      panel.hidden = statuses.length + offered.length + details.length === 0;
      if (panel.hidden) note.textContent = "";
    },
  };
}

/** Forgets what `kept` holds that is not among `drawn`. */
function forgetOthers<T>(
  kept: Map<string, T>,
  drawn: readonly Element[],
  of: (one: T) => Element,
): void {
  for (const [key, one] of kept) if (!drawn.includes(of(one))) kept.delete(key);
}

/** Has `container` hold `children`, moving nothing when it already does. */
function holding(container: HTMLElement, children: readonly HTMLElement[]): void {
  const now = [...container.children];
  if (now.length === children.length && now.every((child, i) => child === children[i])) return;
  container.replaceChildren(...children);
}

/** Runs what `item` of `extension`'s tree offers, while `button` waits. */
type Choose = (extension: string, item: TreeItem, button: HTMLButtonElement) => void;

/** `view` drawn; the items of a tree of `extension` run what they offer through `choose`. */
export function viewed(view: View, extension?: string, choose?: Choose): HTMLElement {
  switch (view.as) {
    case "markdown": {
      const drawn = element(
        "div",
        { className: "contributed-markdown" },
        drawnMarkdown(readable(view.markdown)),
      );
      keepLinksInView(drawn);
      return drawn;
    }
    case "text":
      return element("pre", { className: "contributed-text" }, view.text);
    case "tree":
      return branch(view.items, extension, choose);
    case "diff": {
      const pre = element("pre", { className: "diff" });
      for (const line of view.patch.split("\n"))
        pre.append(element("span", { className: diffLineKind(line) }, `${line}\n`));
      return pre;
    }
    case "gauges":
      return gaugesView(view);
    case "sections":
      return element(
        "div",
        { className: "contributed-sections" },
        ...view.sections.map((section) => {
          // A section of gauges names its usage page on its own heading.
          const page = section.view.as === "gauges" ? webLink(section.view.link) : undefined;
          const title = [
            element("span", { className: "contributed-title" }, section.title),
            ...(section.text === undefined
              ? []
              : [element("span", { className: "contributed-quiet" }, section.text)]),
            ...(page === undefined ? [] : [web(page, `${section.title}'s usage page`)]),
          ];
          const body = viewed(
            section.view.as === "gauges" && page !== undefined
              ? { ...section.view, link: undefined }
              : section.view,
            extension,
            choose,
          );
          // Only a section the extension hands over folded folds: the rest
          // are headings over what is always worth seeing.
          if (section.folded !== true)
            return element(
              "section",
              { className: "view-section" },
              element("div", { className: "view-section-title" }, ...title),
              body,
            );
          return element(
            "details",
            { className: "view-section" },
            element("summary", {}, ...title),
            body,
          );
        }),
      );
  }
}

function iconNamed(name: string, classes: readonly string[], title?: string): HTMLElement[] {
  const known = viewIcon(name);
  if (known === undefined) return [];
  const drawn = icon(known, 13);
  drawn.classList.add(...classes);
  if (title !== undefined) drawn.title = title;
  return [drawn];
}

function branch(items: readonly TreeItem[], extension?: string, choose?: Choose): HTMLElement {
  return element(
    "ul",
    { className: "contributed-tree" },
    ...items.map((item) => {
      const link = webLink(item.link);
      const label =
        item.command !== undefined && extension !== undefined && choose !== undefined
          ? chosen(item, extension, choose)
          : link !== undefined
            ? element(
                "a",
                {
                  className: "contributed-label contributed-link",
                  href: link,
                  target: "_blank",
                  rel: "noopener noreferrer",
                },
                item.label,
              )
            : element("span", { className: "contributed-label" }, item.label);
      const row = element(
        "li",
        { className: item.muted === true ? "contributed-row muted" : "contributed-row" },
        ...(item.icon === undefined ? [] : iconNamed(item.icon, ["contributed-icon"])),
      );
      const said = element("div", { className: "contributed-said" }, label);
      row.append(said);
      for (const badge of item.badges ?? []) {
        const drawn = element("span", { className: "contributed-badge" }, badge.text);
        const color = badgeColor(badge.color);
        if (color !== undefined) drawn.style.setProperty("--badge", color);
        said.append(drawn);
      }
      if (item.text !== undefined)
        said.append(element("span", { className: "contributed-quiet" }, item.text));
      if (item.mark !== undefined)
        row.append(
          ...iconNamed(
            item.mark.icon,
            ["contributed-mark", ...(item.mark.tone === undefined ? [] : [item.mark.tone])],
            item.mark.title,
          ),
        );
      if (item.items !== undefined && item.items.length > 0)
        row.append(branch(item.items, extension, choose));
      return row;
    }),
  );
}

function chosen(item: TreeItem, extension: string, choose: Choose): HTMLButtonElement {
  const button = element("button", {
    className: "contributed-label contributed-item",
    type: "button",
    textContent: item.label,
  });
  button.addEventListener("click", () => choose(extension, item, button));
  return button;
}

function meter(extension: string, status: Of<"status">): HTMLElement {
  const named = status.icon === undefined ? undefined : viewIcon(status.icon);
  const row = element(
    "div",
    {
      className: `meter ${status.icon ?? ""} ${status.tone ?? ""}`.trim(),
      title: `${extension}: ${status.id}`,
    },
    element(
      "div",
      { className: "meter-head" },
      element(
        "span",
        { className: "meter-title" },
        ...(named === undefined ? [] : [meterIcon(named)]),
        status.title ?? status.id,
      ),
      element("span", { className: "meter-text" }, status.text),
    ),
  );
  if (status.level !== undefined) {
    const fill = element("span", { className: "meter-fill" });
    fill.style.width = `${Math.min(1, Math.max(0, status.level)) * 100}%`;
    row.append(element("span", { className: "meter-bar" }, fill));
  }
  if (status.note !== undefined)
    row.append(element("span", { className: "meter-note" }, status.note));
  return row;
}

function meterIcon(name: IconName): HTMLElement {
  const drawn = icon(name, 14);
  drawn.classList.add("meter-icon");
  return drawn;
}
