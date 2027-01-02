// The links of a conversation, in the details: where each leads, who brought
// it up and when.

import type { ConversationLink } from "./conversation-links.ts";
import {
  chips,
  DetailSection,
  findField,
  type KeyedRow,
  type RowAct,
  type RowShown,
} from "./detail-rows.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { formatWhen } from "./when.ts";

export interface LinksView extends DetailView {
  update(links: readonly ConversationLink[]): void;
}

const SHOWN = ["All", "From you", "From the agent"] as const;
/** With fewer links than this, there is nothing to narrow. */
const MANY = 6;
const SECTION = 8;

const MARKS: Readonly<Record<ConversationLink["kind"], RowShown["mark"]>> = {
  pull: "git-pull-request",
  issue: "circle-dot",
  page: "link",
  local: "server",
};

/**
 * The links; `entry` shows an entry in the conversation, and `address` is
 * where what this machine serves is reached from here, or none; `browse`
 * opens that in the system's browser, where it opens in a tab otherwise.
 */
export function linksView(
  entry: ((id: string) => void) | undefined,
  address: (url: string) => string | undefined = (url) => url,
  browse?: (url: string) => void,
): LinksView {
  let links: readonly ConversationLink[] = [];
  let filter: (typeof SHOWN)[number] = "All";
  let typed = "";
  let shown = false;
  const controls = element(
    "div",
    {},
    findField("Find a link", (text) => {
      typed = text;
      draw();
    }),
    chips(SHOWN, (name) => {
      filter = name;
      draw();
    }),
  );
  const forge = new DetailSection("Pull requests and issues", SECTION);
  const pages = new DetailSection("Pages", SECTION);
  const local = new DetailSection("On the session's machine", SECTION);
  const note = element("p", { className: "detail-note", role: "status", hidden: true });
  const panel = element(
    "div",
    { className: "detail-panel links" },
    controls,
    forge.element,
    pages.element,
    local.element,
    note,
  );

  const wanted = (one: ConversationLink) =>
    (filter !== "From you" || one.from === "you") &&
    (filter !== "From the agent" || one.from !== "you") &&
    `${one.title} ${one.where ?? ""} ${one.url}`.toLowerCase().includes(typed);

  const row = (one: ConversationLink): KeyedRow => {
    const url = one.kind === "local" ? address(one.url) : one.url;
    const acts: RowAct[] = [
      ...(browse && one.kind === "local"
        ? [
            {
              icon: "external-link",
              title: "Open in the browser",
              run: () => browse(one.url),
            } as const,
          ]
        : []),
      {
        icon: "copy",
        title: "Copy the address",
        run: () => void navigator.clipboard.writeText(url ?? one.url),
      },
      ...(entry
        ? [
            {
              icon: "message",
              title: "Show in the conversation",
              run: () => entry(one.entry),
            } as const,
          ]
        : []),
    ];
    return {
      key: one.url,
      shown: {
        mark: MARKS[one.kind],
        ...(one.kind === "pull" || one.kind === "issue" ? { tone: "done" } : {}),
        title: one.title,
        ...(url === undefined ? {} : { href: url }),
        says: [one.where, brought(one)].filter(Boolean).join(" · "),
        end: one.at === null ? [] : [formatWhen(one.at, Date.now())],
        acts,
      },
    };
  };

  const draw = () => {
    panel.dataset.count = String(links.length);
    panel.classList.toggle("none", links.length === 0);
    controls.hidden = links.length < MANY;
    if (!shown) return;
    const found = controls.hidden ? links : links.filter(wanted);
    const of = (...kinds: ConversationLink["kind"][]) =>
      found.filter((one) => kinds.includes(one.kind)).map(row);
    forge.draw(of("pull", "issue"));
    pages.draw(of("page"));
    local.draw(of("local"));
    note.hidden = found.length > 0;
    note.textContent = links.length === 0 ? "No links yet." : "No link here is like that.";
  };
  return {
    element: panel,
    update(now) {
      links = now;
      draw();
    },
    show() {
      panel.hidden = false;
      shown = true;
      draw();
    },
    hide() {
      panel.hidden = true;
      shown = false;
    },
  };
}

function brought(one: ConversationLink): string {
  const who = { you: "from you", agent: "", made: "made by the agent" }[one.from];
  return [who, one.times > 1 ? `${one.times} times` : ""].filter(Boolean).join(", ");
}
