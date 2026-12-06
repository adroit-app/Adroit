// What extensions add about a subject, drawn the same for every extension:
// its meters, the commands it offers, and the sections of its details.

import { element } from "./dom.ts";
import { drawnMarkdown } from "./markdown-view.ts";
import type { Added, CommandReply, Contribution, TreeItem, View } from "./work.ts";

/** Runs the command `id` of `extension` about the subject drawn. */
export type RunCommand = (extension: string, id: string) => Promise<CommandReply>;

export interface AddedView {
  element: HTMLElement;
  /** Draws what `added` holds; hidden while it holds nothing. */
  update(added: readonly Added[]): void;
}

type Of<K extends Contribution["kind"]> = Extract<Contribution, { kind: K }>;

export function addedView(label: string, run: RunCommand): AddedView {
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
  const shownSections = new Map<string, { element: HTMLDetailsElement; view: View }>();
  const command = (extension: string, it: Of<"command">) => {
    const key = `${extension}/${it.id}`;
    const kept = buttons.get(key);
    if (kept) {
      kept.textContent = it.title ?? it.id;
      return kept;
    }
    const button = element("button", {
      className: "contributed-command",
      type: "button",
      title: `${extension}: ${it.id}`,
      textContent: it.title ?? it.id,
    });
    button.addEventListener("click", async () => {
      button.disabled = true;
      note.textContent = `${button.textContent}…`;
      try {
        const reply = await run(extension, it.id);
        note.textContent = reply.op === "done" ? (reply.message ?? "") : reply.reason;
      } catch (error) {
        note.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        button.disabled = false;
      }
    });
    buttons.set(key, button);
    return button;
  };
  const section = (extension: string, it: Of<"details">) => {
    const key = `${extension}/${it.id}`;
    const kept = shownSections.get(key);
    if (kept) {
      const summary = kept.element.firstElementChild;
      if (summary) summary.textContent = it.title;
      if (JSON.stringify(kept.view) !== JSON.stringify(it.view)) {
        kept.view = it.view;
        if (kept.element.open && summary) kept.element.replaceChildren(summary, viewed(it.view));
        else if (summary) kept.element.replaceChildren(summary);
      }
      return kept.element;
    }
    const shown = element(
      "details",
      { className: "contributed-section" },
      element("summary", { className: "contributed-title" }, it.title),
    );
    const entry = { element: shown, view: it.view };
    shown.addEventListener("toggle", () => {
      if (shown.open && shown.childElementCount === 1) shown.append(viewed(entry.view));
    });
    shownSections.set(key, entry);
    return shown;
  };
  return {
    element: panel,
    update(added) {
      const statuses: HTMLElement[] = [];
      const offered: HTMLElement[] = [];
      const details: HTMLElement[] = [];
      for (const { extension, contributions } of added)
        for (const it of contributions)
          if (it.kind === "status") statuses.push(meter(extension, it));
          else if (it.kind === "command") offered.push(command(extension, it));
          else details.push(section(extension, it));
      forgetOthers(buttons, offered, (button) => button);
      forgetOthers(shownSections, details, (kept) => kept.element);
      meters.replaceChildren(...statuses);
      holding(commands, offered);
      holding(sections, details);
      meters.hidden = statuses.length === 0;
      commands.hidden = offered.length === 0;
      sections.hidden = details.length === 0;
      if (offered.length === 0) note.textContent = "";
      panel.hidden = statuses.length + offered.length + details.length === 0;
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

function viewed(view: View): HTMLElement {
  switch (view.as) {
    case "markdown":
      return element("div", { className: "contributed-markdown" }, drawnMarkdown(view.markdown));
    case "text":
      return element("pre", { className: "contributed-text" }, view.text);
    case "tree":
      return branch(view.items);
  }
}

function branch(items: readonly TreeItem[]): HTMLElement {
  return element(
    "ul",
    { className: "contributed-tree" },
    ...items.map((item) => {
      const row = element(
        "li",
        {},
        element("span", { className: "contributed-label" }, item.label),
      );
      if (item.text !== undefined)
        row.append(element("span", { className: "contributed-quiet" }, item.text));
      if (item.items !== undefined && item.items.length > 0) row.append(branch(item.items));
      return row;
    }),
  );
}

function meter(extension: string, status: Of<"status">): HTMLElement {
  const row = element(
    "div",
    { className: `meter ${status.tone ?? ""}`.trim(), title: `${extension}: ${status.id}` },
    element("span", { className: "meter-title" }, status.title ?? status.id),
    element("span", { className: "meter-text" }, status.text),
  );
  if (status.level !== undefined) {
    const bar = element("span", { className: "meter-bar" });
    bar.style.setProperty("--level", String(Math.min(1, Math.max(0, status.level))));
    row.append(bar);
  }
  return row;
}
