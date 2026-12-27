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

/** `answer` shows the entry of the conversation that waits; absent where it cannot. */
export function statusView(
  session: Session,
  digest: Digest | undefined,
  branch: BranchWatch,
  answer: ((entry: string) => void) | undefined,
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
  answer?: (entry: string) => void,
): HTMLElement[] {
  const { waiting } = status;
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
    ...(waiting === null ? [] : [question(waiting, answer)]),
    ...(status.says === null
      ? []
      : [
          element(
            "p",
            {
              className: `session-status-says${status.failed ? " failed" : ""}`,
              title: status.says,
            },
            status.says,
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

function question(
  waiting: NonNullable<SessionStatus["waiting"]>,
  answer: ((entry: string) => void) | undefined,
): HTMLElement {
  const go = element(
    "button",
    { type: "button", className: "session-status-answer" },
    icon("message", 13),
    "Answer in the conversation",
  );
  go.addEventListener("click", () => answer?.(waiting.entry));
  return element(
    "div",
    { className: "session-status-ask" },
    element("h4", {}, waiting.permission ? "Asks for your permission" : "Asks you"),
    element(
      "p",
      { className: `session-status-about${waiting.permission ? " mono" : ""}` },
      waiting.about,
    ),
    ...(answer ? [go] : []),
  );
}
