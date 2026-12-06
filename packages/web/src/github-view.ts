// What GitHub holds open of a session's repository: its pull requests and
// issues, and one read whole. Asked when shown and when refreshed, not kept
// current: GitHub answers slowly and counts every call.

import {
  checksStanding,
  checksSummary,
  type Github,
  type GithubReply,
  type Item,
  type Listing,
  type Post,
  type Thread,
  withImages,
} from "./github.ts";
import { type IconName, icon } from "./icons.ts";
import { keepLinksInView, readable } from "./markdown.ts";
import { drawnMarkdown } from "./markdown-view.ts";

export interface GithubView {
  readonly element: HTMLElement;
  show(): void;
  hide(): void;
}

type Place = { at: "list"; listing: Listing } | { at: "thread"; listing: Listing; number: number };

const DID: Record<Post["did"], string> = {
  opened: "opened",
  commented: "commented",
  approved: "approved",
  changes_requested: "requested changes",
  reviewed: "reviewed",
  dismissed: "dismissed a review",
};

/** GitHub's view of the repository holding `path`, asked through `github`. */
export function githubView(github: Github, path: string): GithubView {
  const element = document.createElement("aside");
  element.className = "github";
  keepLinksInView(element);
  let place: Place = { at: "list", listing: "pulls" };
  let reply: GithubReply | undefined;
  // One ask at a time, for the latest place gone to: places passed through
  // while one is answered are never asked, so clicking about does not queue
  // calls to GitHub.
  let wanted: Place | undefined;
  let asking = false;
  const ask = async () => {
    asking = true;
    while (wanted !== undefined) {
      const at = wanted;
      wanted = undefined;
      const answer = await github.ask(
        at.at === "list"
          ? { op: "list", path, listing: at.listing }
          : { op: "thread", path, listing: at.listing, number: at.number },
      );
      if (wanted === undefined && at === place) {
        reply = answer;
        draw();
      }
    }
    asking = false;
  };
  const go = (next: Place) => {
    place = next;
    reply = undefined;
    draw();
    wanted = next;
    if (!asking) ask();
  };
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    properties: Partial<HTMLElementTagNameMap[K]>,
    ...children: Array<Node | string>
  ): HTMLElementTagNameMap[K] => {
    const made = Object.assign(document.createElement(tag), properties);
    made.append(...children);
    return made;
  };
  const button = (text: string, className: string, clicked: () => void) => {
    const made = make("button", { type: "button", className }, text);
    made.addEventListener("click", clicked);
    return made;
  };
  const iconButton = (name: IconName, title: string, clicked: () => void) => {
    const made = make(
      "button",
      { type: "button", className: "icon-button", title },
      icon(name, 14),
    );
    made.addEventListener("click", clicked);
    return made;
  };
  const note = (text: string) => make("p", { className: "note" }, text);
  const markdown = (source: string, thread: Thread) => {
    return drawnMarkdown(withImages(readable(source), thread.images));
  };
  const itemRow = (item: Item, listing: Listing) => {
    const meta = [
      item.author,
      new Date(item.updated_at).toLocaleString(),
      item.draft ? "draft" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const standing = checksStanding(item);
    const labels = item.labels.map((label) => {
      const tag = make("span", { className: "label" }, label.name);
      if (/^[0-9a-f]{6}$/i.test(label.color)) tag.style.setProperty("--label", `#${label.color}`);
      return tag;
    });
    const row = make(
      "button",
      { type: "button", className: `row item${item.draft ? " draft" : ""}` },
      make(
        "span",
        { className: "item-mark" },
        icon(item.pull ? "git-pull-request" : "circle-dot", 14),
      ),
      make(
        "span",
        { className: "item-text" },
        make(
          "span",
          { className: "title" },
          make("span", { className: "tab-number" }, `#${item.number}`),
          ` ${item.title}`,
        ),
        make("span", { className: "meta" }, meta, ...labels),
      ),
    );
    if (standing !== undefined) {
      const mark = make(
        "span",
        { className: `state-glyph ${standing}`, title: checksSummary(item) },
        icon(standing === "fail" ? "x" : standing === "run" ? "loader" : "check", 14),
      );
      row.append(mark);
    }
    row.addEventListener("click", () => go({ at: "thread", listing, number: item.number }));
    return row;
  };
  const post = (said: Post, thread: Thread) => {
    const where =
      said.on === undefined ? "" : ` on ${said.on.path}${said.on.line ? `:${said.on.line}` : ""}`;
    return make(
      "section",
      { className: "post" },
      make(
        "p",
        { className: "meta" },
        `${said.author} ${DID[said.did]}${where} · ${new Date(said.at).toLocaleString()}`,
      ),
      ...(said.body.trim() === "" ? [] : [markdown(said.body, thread)]),
    );
  };
  const threadView = (thread: Thread): Node[] => {
    const item = thread.item;
    const nodes: Node[] = [
      make("h2", {}, `#${item.number} ${item.title}`),
      make(
        "p",
        { className: "meta" },
        `${thread.state}${item.pull ? ` · ${item.pull.head} → ${item.pull.base}` : ""} · `,
        make(
          "a",
          { href: item.url, target: "_blank", rel: "noopener noreferrer" },
          "Open on GitHub",
        ),
      ),
      post(thread.body, thread),
      ...thread.said.map((said) => post(said, thread)),
    ];
    if (thread.checks.length > 0)
      nodes.push(
        make("h3", {}, "Checks"),
        ...thread.checks.map((check) =>
          make("p", { className: `check ${check.outcome}` }, `${check.outcome} · ${check.name}`),
        ),
      );
    if (thread.files.length > 0)
      nodes.push(
        make("h3", {}, "Files"),
        ...thread.files.map((file) => {
          const name = file.previous ? `${file.previous} → ${file.path}` : file.path;
          const pre = make("pre", { className: "diff" });
          for (const line of (file.patch ?? "").split("\n")) {
            const kind = line.startsWith("@@")
              ? "hunk"
              : line.startsWith("+")
                ? "added"
                : line.startsWith("-")
                  ? "removed"
                  : "context";
            pre.append(make("span", { className: kind }, `${line}\n`));
          }
          return make(
            "details",
            {},
            make("summary", {}, `${file.status} ${name} +${file.additions} −${file.deletions}`),
            file.patch === undefined ? note("No diff to show") : pre,
          );
        }),
      );
    return nodes;
  };
  const body = (): Node[] => {
    if (reply === undefined) return [note("Loading…")];
    switch (reply.op) {
      case "failed":
        return [note(reply.reason)];
      case "listed": {
        const listing = place.listing;
        if (reply.items.length === 0)
          return [note(listing === "pulls" ? "No open pull requests" : "No open issues")];
        return [
          make("p", { className: "slug" }, reply.slug),
          ...reply.items.map((item) => itemRow(item, listing)),
        ];
      }
      case "thread":
        return threadView(reply.thread);
    }
  };
  const draw = () => {
    const bar = make("div", { className: "bar" });
    if (place.at === "thread") {
      const listing = place.listing;
      bar.append(iconButton("arrow-left", "Back to the list", () => go({ at: "list", listing })));
    }
    const on = (listing: Listing) => (place.listing === listing ? "tab on" : "tab");
    bar.append(
      button("Pull requests", on("pulls"), () => go({ at: "list", listing: "pulls" })),
      button("Issues", on("issues"), () => go({ at: "list", listing: "issues" })),
      make("span", { className: "flex-spacer" }),
      iconButton("refresh", "Ask GitHub again", () => go(place)),
    );
    const content = make("div", { className: "content" });
    // Appended one by one: a thread may hold more posts than a call takes
    // arguments.
    for (const node of body()) content.append(node);
    element.replaceChildren(bar, content);
  };
  go(place);
  return {
    element,
    show() {
      element.hidden = false;
      go(place);
    },
    hide() {
      element.hidden = true;
    },
  };
}
