// Whom a session answers to and which it manages, in its details.

import { showContextMenu } from "./context-menu.ts";
import { element } from "./dom.ts";
import { familyOf, possibleParents } from "./family.ts";
import type { Session } from "./sessions.ts";
import { glyph } from "./shell.ts";
import { sessionName, sessionState } from "./tree-rows.ts";

export interface FamilySource {
  /** Every session its machine lists. */
  sessions(): readonly Session[];
  go(id: string): void;
  /** Has the session answer to the conversation `parent`, or to the user alone. */
  setParent(parent: string | null): Promise<void>;
}

export interface FamilyView {
  readonly element: HTMLElement;
  update(session: Session): void;
}

export function familyView(session: Session, source: FamilySource): FamilyView {
  const rows = element("div", {});
  const problem = element("p", { className: "problem", role: "status", hidden: true });
  const root = element("div", { className: "session-family" }, rows, problem);
  let drawn: string | undefined;

  const choose = (parent: string | null) => {
    problem.hidden = true;
    void source.setParent(parent).catch((error: unknown) => {
      problem.textContent = error instanceof Error ? error.message : String(error);
      problem.hidden = false;
    });
  };
  const menu = (at: HTMLElement) => {
    const now = session.parent?.code;
    const box = at.getBoundingClientRect();
    showContextMenu(box.left, box.bottom + 4, [
      { label: "None: it answers to you", checked: now === undefined, run: () => choose(null) },
      ...possibleParents(session, source.sessions()).map((one, index) => ({
        label: `${sessionName(one)} (${one.code})`,
        apart: index === 0,
        checked: one.code === now,
        run: () => choose(one.code ?? null),
      })),
    ]);
  };
  const relative = (one: Session) => {
    const made = element(
      "button",
      { type: "button", className: "session-relative", title: one.cwd },
      glyph(sessionState(one), 13, one.unread),
      element("span", { className: "session-code" }, one.code ?? ""),
      element("span", { className: "list-row-name" }, sessionName(one)),
    );
    made.addEventListener("click", () => source.go(one.id));
    return made;
  };

  const draw = () => {
    const { parent, children } = familyOf(session, source.sessions());
    const said = JSON.stringify([
      parent?.code,
      [parent?.session, ...children].map(
        (one) => one && [one.id, one.code, sessionName(one), sessionState(one), one.unread],
      ),
    ]);
    if (said === drawn) return;
    drawn = said;
    const change = element(
      "button",
      { type: "button", className: "talk-more", title: "Choose the session that manages this one" },
      parent === null ? "Choose…" : "Change…",
    );
    change.addEventListener("click", () => menu(change));
    rows.replaceChildren(
      element(
        "div",
        { className: "session-family-head" },
        element("h4", {}, "Parent"),
        parent === null ? element("span", {}, "None") : "",
        change,
      ),
      ...(parent === null
        ? []
        : [
            parent.session
              ? relative(parent.session)
              : element("p", { className: "session-family-gone" }, `${parent.code}, not here now`),
          ]),
      ...(children.length === 0
        ? []
        : [
            element(
              "div",
              { className: "session-family-head" },
              element("h4", {}, "Children"),
              element("span", {}, String(children.length)),
            ),
            ...children.map(relative),
          ]),
    );
  };
  draw();
  return {
    element: root,
    update(now) {
      session = now;
      draw();
    },
  };
}
