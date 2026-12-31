// A proposal never becomes a user instruction merely by being shown.

import type { Party } from "./correspondence.ts";
import { element } from "./dom.ts";
import type { Proposal, RelayAnswer, RelayRequest } from "./relays.ts";

export type ReviewRelay = (request: RelayRequest) => Promise<RelayAnswer>;

/** How long the outcome of a review stays in view when nothing in it needs the user. */
const OUTCOME_SHOWN_MS = 5000;

export function relayIdentity(party: Party): HTMLElement {
  return element(
    "div",
    { className: "relay-identity", title: party.session },
    element("span", { className: "session-code" }, party.code),
    element("strong", { className: "relay-person-name" }, party.name ?? "Session"),
    element("div", { className: "relay-folder" }, party.cwd),
  );
}

export function relayReview(ask: ReviewRelay) {
  const reviewButton = element(
    "button",
    { type: "button", className: "relay-review-button" },
    "Review words",
  );
  const count = element("span", {});
  const banner = element(
    "div",
    { className: "relay-banner", role: "status", hidden: true },
    count,
    reviewButton,
  );
  const outcomeText = element("span", {});
  const dismiss = element("button", { type: "button" }, "Dismiss");
  const outcome = element(
    "div",
    { className: "relay-outcome", role: "status", hidden: true },
    outcomeText,
    dismiss,
  );
  let outcomeTimer: ReturnType<typeof setTimeout> | undefined;
  const hideOutcome = () => {
    clearTimeout(outcomeTimer);
    outcomeTimer = undefined;
    outcome.hidden = true;
  };
  // An outcome that names who was not reached waits for the user; the rest goes by itself.
  const showOutcome = (text: string, waits: boolean) => {
    clearTimeout(outcomeTimer);
    outcomeText.textContent = text;
    outcome.hidden = false;
    outcomeTimer = waits ? undefined : setTimeout(hideOutcome, OUTCOME_SHOWN_MS);
  };
  dismiss.addEventListener("click", hideOutcome);
  const title = element("h2", { className: "relay-review-title" }, "Words to pass on");
  const proposer = element("div", { className: "relay-proposer" });
  const words = element("pre", { className: "relay-body" });
  const targets = element("fieldset", { className: "relay-recipients" });
  const summary = element("span", { className: "relay-selection-summary" });
  const status = element("p", { className: "relay-review-status", role: "status" });
  const problem = element("p", { className: "problem relay-review-problem", role: "alert" });
  const later = element("button", { type: "button", className: "relay-action" }, "Later");
  const decline = element("button", { type: "button", className: "relay-action" }, "Decline");
  const approve = element(
    "button",
    { type: "button", className: "relay-action relay-approve" },
    "Pass on these words",
  );
  const dialog = element(
    "dialog",
    { className: "relay-review", ariaLabel: "Words to pass on" },
    element("header", { className: "relay-review-heading" }, title, proposer),
    element(
      "p",
      { className: "relay-review-explanation" },
      "Review the complete words and choose who receives them. Passing them on does not answer an agent's approval dialog or change its permissions.",
    ),
    element(
      "div",
      { className: "relay-review-content" },
      element("section", { className: "relay-words", ariaLabel: "Proposed words" }, words),
      targets,
    ),
    problem,
    status,
    element("footer", { className: "relay-review-actions" }, summary, later, decline, approve),
  );
  const wrapper = element("section", { className: "relay-notices" }, banner, outcome, dialog);
  let active = true;
  let epoch = 0;
  let pollEpoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Proposal | undefined;
  let selected = new Set<string>();
  let busy = false;

  const buttons = () => {
    const pending = current?.decision.state === "pending";
    targets.disabled = busy || !pending;
    approve.disabled = busy || !pending || selected.size === 0;
    decline.disabled = busy || !pending;
    later.disabled = busy;
    later.textContent = pending ? "Later" : "Close";
    summary.textContent = current
      ? `${selected.size} of ${current.recipients.length} selected`
      : "";
  };
  const show = (proposal: Proposal, preserve?: ReadonlySet<string>) => {
    current = proposal;
    selected = new Set(
      proposal.decision.state === "approved"
        ? proposal.decision.selected
        : proposal.recipients
            .filter((party) => preserve === undefined || preserve.has(party.code))
            .map((party) => party.code),
    );
    proposer.replaceChildren(
      element("span", { className: "relay-proposed-label" }, "Proposed by"),
      relayIdentity(proposal.proposer),
    );
    words.textContent = proposal.body;
    targets.replaceChildren(element("legend", {}, "Pass these words to"));
    for (const party of proposal.recipients) {
      const input = element("input", {
        type: "checkbox",
        className: "relay-recipient-check",
        ariaLabel: `Pass words to ${party.code}`,
        checked: selected.has(party.code),
      });
      input.addEventListener("change", () => {
        if (input.checked) selected.add(party.code);
        else selected.delete(party.code);
        buttons();
      });
      targets.append(
        element("label", { className: "relay-recipient" }, input, relayIdentity(party)),
      );
    }
    status.textContent =
      proposal.decision.state === "pending"
        ? "Nothing is sent until you pass these words on."
        : proposal.decision.state === "approved" && proposal.decision.quoted
          ? "These words repeat a prompt you typed, so they were sent without review."
          : proposal.decision.state === "approved"
            ? "These words have already been approved."
            : "These words were declined.";
    buttons();
  };
  const poll = async () => {
    clearTimeout(timer);
    const turn = ++pollEpoch;
    try {
      const reply = await ask({ op: "count" });
      if (!active || turn !== pollEpoch) return;
      if (reply.op !== "count") throw new Error("The machine did not return the review count.");
      banner.hidden = reply.pending === 0;
      count.textContent = `Words to pass on: ${reply.pending} ${reply.pending === 1 ? "proposal" : "proposals"}`;
    } catch (error) {
      if (active && turn === pollEpoch && dialog.open) problem.textContent = String(error);
    } finally {
      if (active && turn === pollEpoch) timer = setTimeout(() => void poll(), 1000);
    }
  };
  const review = async (id?: string) => {
    if (!active || busy) return;
    const turn = ++epoch;
    hideOutcome();
    current = undefined;
    selected.clear();
    words.textContent = "Loading proposed words…";
    proposer.replaceChildren();
    targets.replaceChildren();
    problem.textContent = "";
    status.textContent = "";
    buttons();
    if (!dialog.open) dialog.showModal();
    try {
      let proposal: Proposal | undefined;
      if (id !== undefined) {
        const reply = await ask({ op: "read", id });
        if (reply.op !== "proposal")
          throw new Error("The machine did not return the proposed words.");
        proposal = reply.proposal;
      } else {
        const reply = await ask({ op: "pending" });
        if (reply.op !== "proposals")
          throw new Error("The machine did not return the pending reviews.");
        proposal = reply.proposals[0];
      }
      if (!active || turn !== epoch || !dialog.open) return;
      if (proposal) show(proposal);
      else {
        words.textContent = "No words await review.";
        buttons();
      }
    } catch (error) {
      if (active && turn === epoch && dialog.open) problem.textContent = String(error);
    }
  };
  const decide = async (pass: boolean) => {
    if (!current || busy || current.decision.state !== "pending") return;
    const id = current.id;
    const to = current.recipients
      .filter((party) => selected.has(party.code))
      .map((party) => party.code);
    if (pass && to.length === 0) return;
    busy = true;
    buttons();
    problem.textContent = "";
    status.textContent = pass ? "Queuing the reviewed words…" : "Declining the proposed words…";
    const turn = ++epoch;
    try {
      const reply = await ask(pass ? { op: "approve", id, to } : { op: "decline", id });
      if (reply.op !== "proposal")
        throw new Error("The machine did not confirm the review decision.");
      if (!active || turn !== epoch) return;
      const decision = reply.proposal.decision;
      if (decision.state === "approved") {
        const n = decision.sent.length;
        let text = `Queued your words for ${n} ${n === 1 ? "conversation" : "conversations"}.`;
        if (decision.missed.length)
          text += ` Could not queue for: ${decision.missed.map((party) => `${party.name ?? "Session"} (${party.code})`).join(", ")}.`;
        showOutcome(text, decision.missed.length > 0);
      } else showOutcome("Declined the proposed words.", false);
      dialog.close();
      clearTimeout(timer);
      void poll();
    } catch (error) {
      if (!active || turn !== epoch) return;
      problem.textContent = String(error);
      try {
        const latest = await ask({ op: "read", id });
        if (active && turn === epoch && dialog.open && latest.op === "proposal")
          show(latest.proposal, new Set(to));
      } catch {
        /* The retained proposal remains visible while its machine reconnects. */
      }
    } finally {
      busy = false;
      if (active) buttons();
    }
  };
  reviewButton.addEventListener("click", () => void review());
  approve.addEventListener("click", () => void decide(true));
  decline.addEventListener("click", () => void decide(false));
  later.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!busy) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) {
      epoch++;
      current = undefined;
      selected.clear();
    }
  });
  void poll();
  return {
    element: wrapper,
    review: (id?: string) => void review(id),
    close() {
      active = false;
      epoch++;
      clearTimeout(timer);
      clearTimeout(outcomeTimer);
      dialog.close();
      wrapper.remove();
    },
  };
}
