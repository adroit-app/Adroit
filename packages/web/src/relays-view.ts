// Both conversations retain the same proposal and the user's decision.

import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { relayIdentity } from "./relay-review.ts";
import type { Proposal, RelayPage } from "./relays.ts";

function card(proposal: Proposal, review?: (id: string) => void): HTMLElement {
  const state = proposal.decision.state;
  const made = element(
    "article",
    { className: "relay-record" },
    element(
      "header",
      { className: "relay-record-heading" },
      element(
        "strong",
        {},
        state === "pending"
          ? "Waiting for review"
          : proposal.decision.state === "approved" && proposal.decision.quoted
            ? "Sent as you typed it"
            : state === "approved"
              ? "Approved"
              : "Declined",
      ),
    ),
    element("span", { className: "relay-direction" }, "From"),
    relayIdentity(proposal.proposer),
    element("pre", { className: "relay-body" }, proposal.body),
  );
  made.dataset.id = proposal.id;
  made.dataset.decision = state;
  const decision = proposal.decision;
  for (const recipient of proposal.recipients) {
    const disposition =
      decision.state !== "approved"
        ? "Proposed recipient"
        : !decision.selected.includes(recipient.code)
          ? "Not selected"
          : decision.missed.some((party) => party.code === recipient.code)
            ? "Unavailable"
            : "Queued";
    made.append(
      element(
        "section",
        { className: "relay-record-recipient" },
        element("span", { className: "relay-direction" }, disposition),
        relayIdentity(recipient),
      ),
    );
  }
  const when = proposal.decision.state === "pending" ? proposal.at : proposal.decision.at;
  const date = new Date(when);
  if (Number.isFinite(date.getTime()))
    made.append(
      element(
        "time",
        { className: "relay-record-time", dateTime: date.toISOString() },
        date.toLocaleString(),
      ),
    );
  if (state === "approved")
    made.append(element("p", { className: "note" }, "Delivery receipts are in Correspondence."));
  if (state === "pending" && review) {
    const button = element(
      "button",
      { type: "button", className: "relay-record-review" },
      "Review words",
    );
    button.addEventListener("click", () => review(proposal.id));
    made.append(button);
  }
  return made;
}

export function relaysView(
  read: (after?: number) => Promise<RelayPage>,
  review?: (id: string) => void,
): DetailView & { close(): void } {
  const list = element("div", { className: "relay-history" });
  const problem = element("p", { className: "problem", role: "status" });
  const previous = element("button", { type: "button", disabled: true }, "Previous");
  const next = element("button", { type: "button", disabled: true }, "Next proposals");
  const panel = element(
    "div",
    { className: "relay-history-panel" },
    list,
    problem,
    element(
      "nav",
      { className: "correspondence-pages", ariaLabel: "Relay history pages" },
      previous,
      next,
    ),
  );
  const history: number[] = [];
  let active = false;
  let generation = 0;
  let after = 0;
  let following: number | null = null;
  let displayed = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = async (turn: number) => {
    try {
      const page = await read(after);
      if (!active || turn !== generation) return;
      following = page.next;
      problem.textContent = "";
      const signature = JSON.stringify(page.proposals);
      if (signature !== displayed) {
        displayed = signature;
        list.replaceChildren(
          ...(page.proposals.length
            ? page.proposals.map((proposal) => card(proposal, review))
            : [element("p", { className: "note" }, "No words have been proposed to pass on.")]),
        );
      }
      previous.disabled = history.length === 0;
      next.disabled = following === null;
    } catch (error) {
      if (active && turn === generation) problem.textContent = String(error);
    } finally {
      if (active && turn === generation) timer = setTimeout(() => void load(turn), 750);
    }
  };
  const refresh = () => {
    clearTimeout(timer);
    previous.disabled = true;
    next.disabled = true;
    void load(++generation);
  };
  previous.addEventListener("click", () => {
    const cursor = history.pop();
    if (cursor === undefined) return;
    after = cursor;
    refresh();
  });
  next.addEventListener("click", () => {
    if (following === null) return;
    history.push(after);
    after = following;
    refresh();
  });
  const hide = () => {
    active = false;
    generation++;
    clearTimeout(timer);
    panel.hidden = true;
  };
  return {
    element: panel,
    show() {
      panel.hidden = false;
      if (active) return;
      active = true;
      refresh();
    },
    hide,
    close: hide,
  };
}
