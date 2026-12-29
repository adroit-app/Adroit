// How a session stands, in the details: what it does now comes before
// anything else, and what it waits on the user for before that.

import "./session-status.css";
import type { BranchWatch } from "./branch-watch.ts";
import type { DetailView } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import { type FamilySource, familyView } from "./family-view.ts";
import { icon } from "./icons.ts";
import { type SessionStatus, sessionStatus } from "./session-status.ts";
import type { Session } from "./sessions.ts";

export interface StatusView extends DetailView {
  update(session: Session): void;
  conversation(digest: Digest): void;
  close(): void;
}

/** Leads to where the session is answered; each absent where it cannot be. */
export interface AnswerReach {
  /** Shows the entry of the conversation that waits. */
  entry?: ((id: string) => void) | undefined;
  /** Goes to the prompt, for a question asked in words. */
  prompt?: (() => void) | undefined;
}

export function statusView(
  session: Session,
  digest: Digest | undefined,
  branch: BranchWatch,
  answer: AnswerReach,
  relatives?: FamilySource,
): StatusView {
  const family = relatives && familyView(session, relatives);
  const parts = element("div", { className: "session-status-parts" });
  const panel = element(
    "div",
    { className: "session-status" },
    parts,
    ...(family ? [family.element] : []),
  );
  const since = element("span", { className: "session-status-since" });
  let drawn: string | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let release: (() => void) | undefined;

  const draw = () => {
    const now = Date.now();
    const status = sessionStatus(session, digest, branch.told?.names ?? [], now);
    if (since.textContent !== status.since) since.textContent = status.since;
    // The rest is drawn anew only when it says something else, so that a press on it lands.
    const said = JSON.stringify({ ...status, since: null });
    if (said === drawn) return;
    drawn = said;
    parts.replaceChildren(...statusParts(status, since, answer));
  };
  const unsubscribe = branch.subscribe(draw);
  draw();
  return {
    element: panel,
    update(now) {
      session = now;
      family?.update(now);
      draw();
    },
    conversation(now) {
      digest = now;
      draw();
    },
    show() {
      panel.hidden = false;
      release ??= branch.hold();
      clock ??= setInterval(draw, 1000);
      draw();
    },
    hide() {
      panel.hidden = true;
      release?.();
      release = undefined;
      clearInterval(clock);
      clock = undefined;
    },
    close() {
      unsubscribe();
      release?.();
      clearInterval(clock);
    },
  };
}

export function statusParts(
  status: SessionStatus,
  since: HTMLElement,
  answer: AnswerReach = {},
): HTMLElement[] {
  const { waiting, says } = status;
  const { entry, prompt } = answer;
  return [
    element(
      "div",
      { className: "session-status-line" },
      element(
        "span",
        { className: `state-badge ${status.state}${status.unread ? " unread" : ""}` },
        status.label,
      ),
      since,
      element("span", { className: "session-status-who", title: status.who }, status.who),
    ),
    ...(waiting === null
      ? []
      : [
          question(
            waiting.permission && !status.tended ? "Asks for your permission" : asks(status),
            waiting.about,
            waiting.permission,
            entry && (() => entry(waiting.entry)),
          ),
        ]),
    ...(says === null
      ? []
      : status.asked
        ? [question(asks(status), says, false, prompt)]
        : [
            element(
              "p",
              {
                className: `session-status-says${status.failed ? " failed" : ""}`,
                title: says,
              },
              says,
            ),
          ]),
    element(
      "dl",
      { className: "detail-facts" },
      ...status.facts.flatMap(({ key, value }) => [
        element("dt", {}, key),
        element("dd", { className: "mono" }, value),
      ]),
    ),
  ];
}

function asks(status: SessionStatus): string {
  return status.tended ? "Asks its parent" : "Asks you";
}

function question(
  heading: string,
  about: string,
  command: boolean,
  answer: (() => void) | undefined,
): HTMLElement {
  const go = element(
    "button",
    { type: "button", className: "session-status-answer" },
    icon("message", 13),
    "Answer in the conversation",
  );
  go.addEventListener("click", () => answer?.());
  return element(
    "div",
    { className: "session-status-ask" },
    element("h4", {}, heading),
    element("p", { className: `session-status-about${command ? " mono" : ""}` }, about),
    ...(answer ? [go] : []),
  );
}
