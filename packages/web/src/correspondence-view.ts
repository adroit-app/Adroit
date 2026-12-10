// The shared correspondence, read only while its details tab is visible.

import type { ImportedPage, Message, Page, Party } from "./correspondence.ts";
import { importedHistoryView } from "./imported-history-view.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";

const STATES: Readonly<Record<Message["delivery"]["state"], string>> = {
  pending: "Pending",
  sending: "Sending",
  accepted: "Accepted",
  failed: "Failed",
  uncertain: "Delivery uncertain",
};

function party(label: string, value: Party): HTMLElement {
  return element(
    "div",
    { className: "correspondence-party", title: value.session },
    element("span", { className: "correspondence-direction" }, label),
    element("span", { className: "session-code" }, value.code),
    element("span", {}, value.name ?? value.code),
    element("div", { className: "correspondence-folder" }, value.cwd),
  );
}

function card(message: Message): HTMLElement {
  const status = element(
    "span",
    { className: "correspondence-state" },
    STATES[message.delivery.state],
  );
  const made = element(
    "article",
    { className: "correspondence-message" },
    element(
      "header",
      {},
      status,
      element(
        "time",
        { dateTime: new Date(message.at).toISOString() },
        new Date(message.at).toLocaleString(),
      ),
    ),
    party("From", message.sender),
    party("To", message.recipient),
    element("p", { className: "correspondence-body" }, message.body),
  );
  made.dataset.kind = message.kind ?? "message";
  if (message.handling) made.dataset.handling = message.handling;
  if (message.kind === "relayed")
    made.append(element("p", { className: "correspondence-handling" }, "Your words"));
  if (message.kind === "request")
    made.append(
      element(
        "p",
        { className: "correspondence-handling" },
        message.handling === "work"
          ? "Work request"
          : message.handling === "information"
            ? "Information only"
            : "Awaiting handover",
      ),
    );
  made.dataset.id = message.id;
  made.dataset.state = message.delivery.state;
  if (message.delivery.state === "uncertain")
    made.append(
      element(
        "p",
        { className: "note" },
        "The native receipt could not be confirmed. This message will not be sent again automatically.",
      ),
    );
  if (message.delivery.state === "failed")
    made.append(element("p", { className: "problem" }, message.delivery.reason));
  return made;
}

export function correspondenceView(
  read: (after?: number) => Promise<Page>,
  readImported?: (after?: number) => Promise<ImportedPage>,
): DetailView & { close(): void } {
  const list = element("div", { className: "correspondence-list" });
  const problem = element("p", { className: "problem", role: "status" });
  const previous = element("button", { type: "button", disabled: true }, "Previous");
  const next = element("button", { type: "button", disabled: true }, "Next messages");
  const panel = element(
    "div",
    { className: "correspondence-panel" },
    list,
    problem,
    element(
      "nav",
      { className: "correspondence-pages", ariaLabel: "Correspondence pages" },
      previous,
      next,
    ),
  );
  const imported = readImported ? importedHistoryView(readImported) : undefined;
  if (imported) panel.append(imported.element);
  const history: number[] = [];
  let after = 0;
  let following: number | null = null;
  let active = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let displayed = "";
  const load = async (epoch: number) => {
    try {
      const page = await read(after);
      if (!active || epoch !== generation) return;
      problem.textContent = "";
      if (page.has_imported) imported?.show();
      else imported?.hide();
      following = page.next;
      const signature = JSON.stringify([page.messages, page.has_imported ?? false]);
      if (signature !== displayed) {
        displayed = signature;
        list.replaceChildren(
          ...(page.messages.length
            ? page.messages.map(card)
            : [
                element(
                  "p",
                  { className: "note" },
                  page.has_imported ? "No current correspondence yet." : "No correspondence yet.",
                ),
              ]),
        );
      }
      previous.disabled = history.length === 0;
      next.disabled = following === null;
    } catch (error) {
      if (active && epoch === generation) problem.textContent = String(error);
    } finally {
      if (active && epoch === generation) timer = setTimeout(() => void load(epoch), 750);
    }
  };
  const refresh = () => {
    clearTimeout(timer);
    previous.disabled = true;
    next.disabled = true;
    void load(++generation);
  };
  next.addEventListener("click", () => {
    if (following === null) return;
    history.push(after);
    after = following;
    refresh();
  });
  previous.addEventListener("click", () => {
    const value = history.pop();
    if (value === undefined) return;
    after = value;
    refresh();
  });
  const hide = () => {
    active = false;
    generation++;
    clearTimeout(timer);
    panel.hidden = true;
    imported?.hide();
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
