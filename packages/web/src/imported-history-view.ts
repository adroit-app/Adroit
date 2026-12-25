// Imported records are evidence of past activity, never current actions.
import type { ImportedPage, ImportedParty, ImportedRecord } from "./correspondence.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";

function party(label: string, value: ImportedParty): HTMLElement {
  return element(
    "div",
    { className: "correspondence-party", title: value.id },
    element("span", { className: "correspondence-direction" }, label),
    element("span", { className: "session-code" }, value.code),
    element("span", {}, value.name || value.code),
    element("div", { className: "correspondence-folder" }, value.cwd),
  );
}

function card(record: ImportedRecord): HTMLElement {
  const body = element("div", { className: "imported-details" });
  let state: string;
  switch (record.kind) {
    case "opener":
      state = "Opened in old Adroit";
      body.append(party("Opened by", record.parent), party("Conversation", record.child));
      break;
    case "message":
      state =
        record.message_kind === "declined"
          ? "Declined in old Adroit"
          : record.delivered
            ? "Delivered in old Adroit"
            : "Pending in old Adroit";
      if (record.outside !== null) body.append(element("p", {}, `From outside: ${record.outside}`));
      else if (record.sender) body.append(party("From", record.sender));
      body.append(
        party("To", record.recipient),
        element("p", { className: "note" }, `Old ${record.message_kind}`),
        element("p", { className: "correspondence-body imported-body" }, record.body),
      );
      break;
    case "relay":
      state =
        record.decision === "approved"
          ? "Approved in old Adroit"
          : record.decision === "declined"
            ? "Declined in old Adroit"
            : "Pending in old Adroit";
      body.append(
        party("Proposed by", record.proposer),
        element("p", { className: "note" }, "Proposed recipients"),
        ...record.recipients.map((value) => party("To", value)),
        element("p", { className: "correspondence-body imported-body" }, record.body),
      );
      break;
    case "timeline":
      state = "Task changes in old Adroit";
      body.append(party("Conversation", record.conversation));
      for (const op of record.ops) {
        const item = element(
          "div",
          { className: "imported-operation" },
          element("p", {}, `${op.op}: ${op.id}`),
        );
        if (op.op !== "remove") {
          if (op.title != null) item.append(element("p", {}, op.title));
          if (op.status != null) item.append(element("p", {}, `Status: ${op.status}`));
          if (op.weight != null) item.append(element("p", {}, `Weight: ${op.weight}`));
          if (op.op === "add" && op.parent != null)
            item.append(element("p", {}, `Parent: ${op.parent}`));
          for (const text of [op.description, op.note])
            if (text != null) item.append(element("p", { className: "correspondence-body" }, text));
        }
        body.append(item);
      }
      break;
    case "grant":
      state = "Past work-request permission";
      body.append(
        party("From", record.sender),
        party("To", record.recipient),
        element(
          "p",
          {},
          `Work requests were ${record.allowed ? "allowed" : "not allowed"} in old Adroit. Current permissions are unchanged.`,
        ),
      );
      break;
  }
  const header = element(
    "header",
    {},
    element("span", { className: "correspondence-state" }, state),
  );
  if (record.at !== null) {
    const date = new Date(record.at);
    if (Number.isFinite(date.getTime()))
      header.append(element("time", { dateTime: date.toISOString() }, date.toLocaleString()));
  }
  const made = element(
    "article",
    { className: "imported-record" },
    header,
    element("p", { className: "note" }, `Source: ${record.source}`),
    body,
  );
  made.dataset.key = record.key;
  made.dataset.kind = record.kind;
  return made;
}

export function importedHistoryView(read: (after?: number) => Promise<ImportedPage>): DetailView {
  const list = element("div", { className: "imported-list" });
  const problem = element("p", { className: "problem", role: "status" });
  const previous = element(
    "button",
    { type: "button", className: "button", disabled: true },
    "Previous imported records",
  );
  const next = element(
    "button",
    { type: "button", className: "button", disabled: true },
    "Next imported records",
  );
  const panel = element(
    "section",
    { className: "imported-history", hidden: true },
    element("h3", { className: "imported-heading" }, "Imported history"),
    element(
      "p",
      { className: "note" },
      "Old Adroit · read-only. Past decisions do not authorize current work.",
    ),
    list,
    problem,
    element(
      "nav",
      { className: "correspondence-pages", ariaLabel: "Imported history pages" },
      previous,
      next,
    ),
  );
  let active = false;
  let generation = 0;
  let after = 0;
  let following: number | null = null;
  let displayed = "";
  const history: number[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = async (epoch: number) => {
    try {
      const page = await read(after);
      if (!active || epoch !== generation) return;
      problem.textContent = "";
      following = page.next;
      const signature = JSON.stringify(page.records);
      if (signature !== displayed) {
        displayed = signature;
        list.replaceChildren(
          ...(page.records.length
            ? page.records.map(card)
            : [element("p", { className: "note" }, "No imported records.")]),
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
    const cursor = history.pop();
    if (cursor === undefined) return;
    after = cursor;
    refresh();
  });
  return {
    element: panel,
    show() {
      panel.hidden = false;
      if (active) return;
      active = true;
      refresh();
    },
    hide() {
      panel.hidden = true;
      active = false;
      generation++;
      clearTimeout(timer);
    },
  };
}
