// What a session and others said to each other, in the details: one talk for
// each other session, with what waits on the user in its place.

import "./messages.css";
import { isLong } from "@adroit-app/chat-core";
import { showContextMenu } from "./context-menu.ts";
import type { Party } from "./correspondence.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import type { ExchangeWatch } from "./exchange-watch.ts";
import { type Exchange, grantFor, mayAsk, type Said } from "./exchanges.ts";
import { type IconName, icon } from "./icons.ts";
import { importedHistoryView } from "./imported-history-view.ts";
import { formatWhen } from "./when.ts";

/** What is known here of the session a conversation's code names. */
export type FindPeer = (code: string) => { name: string; go(): void } | undefined;

const LAST = 20;

export function messagesView(
  watch: ExchangeWatch,
  find: FindPeer = () => undefined,
): DetailView & { close(): void } {
  const talks = element("div", {});
  const note = element("p", { className: "detail-note", role: "status", hidden: true });
  const imported = watch.source.imported && importedHistoryView(watch.source.imported);
  const panel = element(
    "div",
    { className: "detail-panel messages" },
    talks,
    note,
    ...(imported ? [imported.element] : []),
  );
  let release: (() => void) | undefined;
  let refused: string | null = null;
  const whole = new Set<string>();
  const unclipped = new Set<string>();
  const drawn = new Map<string, { text: string; element: HTMLElement }>();

  /** Does what the user chose, saying what went wrong with it. */
  const act = (run: () => Promise<void>) => {
    refused = null;
    void run()
      .catch((error: unknown) => {
        refused = error instanceof Error ? error.message : String(error);
      })
      .finally(draw);
  };

  const iconButton = (name: IconName, title: string, run: (button: HTMLElement) => void) => {
    const made = element(
      "button",
      { type: "button", className: "icon-button", title, ariaLabel: title },
      icon(name, 13),
    );
    made.addEventListener("click", () => run(made));
    return made;
  };

  const menu = (peer: Party, at: HTMLElement) => {
    const { policy } = watch.told;
    const known = find(peer.code);
    const box = at.getBoundingClientRect();
    const accepts = policy !== null && mayAsk(policy, peer.code);
    showContextMenu(box.left, box.bottom + 4, [
      ...(known
        ? [{ label: "Go to this session", icon: "arrow-up-right", run: known.go } as const]
        : []),
      {
        label: "Copy its code",
        icon: "copy",
        run: () => void navigator.clipboard.writeText(peer.code),
      },
      ...(policy === null
        ? []
        : [
            {
              label: policy.settings.requests
                ? "Accept work from it"
                : "Accept work from it (off for this machine)",
              apart: true,
              checked: accepts,
              disabled: !policy.settings.requests,
              run: () => act(() => watch.grant(peer.code, grantFor(policy, peer.code, !accepts))),
            },
          ]),
    ]);
  };

  const decision = (said: Said): HTMLElement[] => {
    const { proposal } = said;
    if (!proposal) return [];
    const button = (name: IconName, label: string, run: () => void) => {
      const made = element(
        "button",
        { type: "button", className: "button talk-decision" },
        icon(name, 13),
        label,
      );
      made.addEventListener("click", run);
      return made;
    };
    const { review } = watch.source;
    const several = proposal.recipients.length > 1;
    const codes = proposal.recipients.map((one) => one.code);
    return [
      element(
        "div",
        { className: "talk-decisions" },
        several && review
          ? button("check", `Choose among ${codes.length} sessions…`, () => review(proposal.id))
          : button("check", "Pass on", () => act(() => watch.decide(proposal.id, codes))),
        button("x", "Decline", () => act(() => watch.decide(proposal.id, null))),
      ),
    ];
  };

  const bubble = (said: Said): HTMLElement => {
    const { label, mark, tone } = telling(said);
    const clipped = said.proposal === undefined && isLong(said.body) && !unclipped.has(said.id);
    const body = element("div", { className: `talk-body${clipped ? " clipped" : ""}` }, said.body);
    const made = element(
      "article",
      { className: `talk-said${said.ours ? " ours" : ""}` },
      element(
        "small",
        { className: tone },
        ...(mark ? [icon(mark, 11)] : []),
        [label, formatWhen(said.at, Date.now())].filter(Boolean).join(" · "),
      ),
      body,
      ...decision(said),
    );
    if (clipped) {
      const more = element("button", { type: "button", className: "talk-more" }, "Show all");
      more.addEventListener("click", () => {
        unclipped.add(said.id);
        body.classList.remove("clipped");
        more.remove();
      });
      made.append(more);
    }
    return made;
  };

  const talk = ({ peer, said, waiting }: Exchange): HTMLElement => {
    const known = find(peer.code);
    const name = known?.name ?? peer.name ?? peer.code;
    const shown = whole.has(peer.code) ? said : said.slice(-LAST);
    const earlier = element(
      "button",
      { type: "button", className: "talk-more", hidden: shown.length === said.length },
      `Show ${said.length - shown.length} earlier`,
    );
    earlier.addEventListener("click", () => {
      whole.add(peer.code);
      draw();
    });
    return element(
      "section",
      { className: "detail-section", ariaLabel: name },
      element(
        "div",
        { className: "detail-head" },
        element("h4", { title: `${name}\n${peer.cwd}` }, name),
        ...(waiting === 0
          ? []
          : [element("span", { className: "talk-waiting" }, `${waiting} waiting for you`)]),
        element("span", { className: "detail-spacer" }),
        ...(known ? [iconButton("arrow-up-right", "Go to this session", known.go)] : []),
        iconButton("dots", "More", (button) => menu(peer, button)),
      ),
      element("div", { className: "talk" }, earlier, ...shown.map(bubble)),
    );
  };

  const draw = () => {
    const { told } = watch;
    const codes = new Set(told.exchanges.map((one) => one.peer.code));
    for (const [code, one] of drawn)
      if (!codes.has(code)) {
        one.element.remove();
        drawn.delete(code);
      }
    told.exchanges.forEach((one, at) => {
      const { code } = one.peer;
      const text = JSON.stringify([one, find(code)?.name, whole.has(code)]);
      let had = drawn.get(code);
      // Drawn again only when it changed, so a button in it keeps the keys.
      if (had?.text !== text) {
        const made = talk(one);
        had?.element.replaceWith(made);
        had = { text, element: made };
        drawn.set(code, had);
      }
      const there = talks.children[at];
      if (there !== had.element) talks.insertBefore(had.element, there ?? null);
    });
    const problem = refused ?? told.problem;
    note.hidden = problem === null && (told.exchanges.length > 0 || told.imported);
    note.classList.toggle("problem", problem !== null);
    note.textContent = problem ?? "This session has not spoken with another yet.";
    if (release && told.imported) imported?.show();
    else imported?.hide();
  };
  const unsubscribe = watch.subscribe(draw);
  const hide = () => {
    panel.hidden = true;
    release?.();
    release = undefined;
    imported?.hide();
  };
  return {
    element: panel,
    show() {
      panel.hidden = false;
      release ??= watch.closely();
      draw();
    },
    hide,
    close() {
      hide();
      unsubscribe();
    },
  };
}

/** How a bubble is headed: what it is, and what became of it. */
function telling(said: Said): { label: string; mark?: IconName; tone: string } {
  switch (said.state) {
    case "failed":
      return { label: `Not delivered: ${said.reason}`, mark: "alert-triangle", tone: "fail" };
    case "uncertain":
      return {
        label: "Not known to have arrived; it is not sent again",
        mark: "alert-triangle",
        tone: "fail",
      };
    case "proposed":
      return {
        label: "Wants to pass these on as your words",
        mark: "arrow-forward-up",
        tone: "yours",
      };
    case "declined":
      return { label: "You did not pass these on", mark: "x", tone: "" };
    case "missed":
      return {
        label: "Not passed on: the session could not take it",
        mark: "alert-triangle",
        tone: "fail",
      };
  }
  const kind = {
    message: "",
    work: "Asked for work",
    information: "Asked for work, taken as information",
    yours: "Your words",
    parent: "As its parent",
    notice: "Told by Adroit",
  }[said.as];
  const label = [kind, said.state === "waiting" ? "on its way" : ""].filter(Boolean).join(" · ");
  return said.as === "yours"
    ? { label, mark: "arrow-forward-up", tone: "yours" }
    : { label, tone: "" };
}
