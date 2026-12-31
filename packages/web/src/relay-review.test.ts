import { afterEach, describe, expect, it, vi } from "vitest";
import type { Party } from "./correspondence.ts";
import type { Proposal, RelayAnswer, RelayRequest } from "./relays.ts";

class Element extends EventTarget {
  hidden = false;
  disabled = false;
  open = false;
  checked = false;
  className = "";
  textContent = "";
  children: Element[] = [];
  append(...children: unknown[]) {
    for (const child of children) {
      if (child instanceof Element) this.children.push(child);
      else this.textContent += String(child);
    }
  }
  replaceChildren(...children: unknown[]) {
    this.children = [];
    this.append(...children);
  }
  remove() {}
  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
  find(className: string): Element {
    const found = this.all().find((element) => element.className.split(" ").includes(className));
    if (!found) throw new Error(`No element has the class ${className}.`);
    return found;
  }
  button(label: string): Element {
    const found = this.all().find((element) => element.textContent === label);
    if (!found) throw new Error(`No element reads ${label}.`);
    return found;
  }
  all(): Element[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}
vi.mock("./dom.ts", () => ({
  element: (_tag: string, properties: object, ...children: unknown[]) => {
    const element = Object.assign(new Element(), properties);
    element.append(...children);
    return element;
  },
}));

import { relayReview } from "./relay-review.ts";

afterEach(() => vi.useRealTimers());

const party = (code: string): Party => ({
  code,
  session: `session-${code}`,
  name: null,
  cwd: "/w",
});
const pending = (id: string): Proposal => ({
  sequence: 1,
  id,
  proposer: party("prop"),
  recipients: [party("aaaa"), party("bbbb")],
  body: "words",
  at: 1,
  decision: { state: "pending" },
});

/** A machine whose approval reaches every recipient but those in `missed`. */
function machine(missed: Party[] = []) {
  const proposals = new Map<string, Proposal>();
  const ask = async (request: RelayRequest): Promise<RelayAnswer> => {
    switch (request.op) {
      case "count":
        return { op: "count", pending: 1 };
      case "read": {
        const proposal = proposals.get(request.id) ?? pending(request.id);
        proposals.set(request.id, proposal);
        return { op: "proposal", proposal };
      }
      case "approve": {
        const proposal = pending(request.id);
        proposal.decision = {
          state: "approved",
          at: 2,
          selected: request.to,
          sent: request.to.filter((code) => !missed.some((party) => party.code === code)),
          missed,
        };
        proposals.set(request.id, proposal);
        return { op: "proposal", proposal };
      }
      case "decline": {
        const proposal = pending(request.id);
        proposal.decision = { state: "declined", at: 2 };
        proposals.set(request.id, proposal);
        return { op: "proposal", proposal };
      }
      default:
        return { op: "proposals", proposals: [], next: null, pending: 0 };
    }
  };
  return ask;
}

async function decided(review: ReturnType<typeof relayReview>, id: string, pass = true) {
  const root = review.element as unknown as Element;
  review.review(id);
  await vi.advanceTimersByTimeAsync(0);
  root.button(pass ? "Pass on these words" : "Decline").click();
  await vi.advanceTimersByTimeAsync(0);
  return root.find("relay-outcome");
}

describe("the outcome of a relay review", () => {
  it("goes away on its own a few seconds after the words were queued", async () => {
    vi.useFakeTimers();
    const review = relayReview(machine());
    const outcome = await decided(review, "one");
    expect(outcome.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(4999);
    expect(outcome.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.hidden).toBe(true);
    review.close();
  });

  it("stays until dismissed when some recipients could not be reached", async () => {
    vi.useFakeTimers();
    const review = relayReview(machine([party("bbbb")]));
    const root = review.element as unknown as Element;
    const outcome = await decided(review, "one");
    expect(outcome.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcome.hidden).toBe(false);
    root.button("Dismiss").click();
    expect(outcome.hidden).toBe(true);
    review.close();
  });

  it("makes way for the next review, and a new outcome starts its own time", async () => {
    vi.useFakeTimers();
    const review = relayReview(machine());
    const root = review.element as unknown as Element;
    const outcome = await decided(review, "one");
    await vi.advanceTimersByTimeAsync(3000);
    review.review("two");
    expect(outcome.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    root.button("Decline").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(outcome.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(outcome.hidden).toBe(true);
    review.close();
  });

  it("leaves no timer behind once closed", async () => {
    vi.useFakeTimers();
    const review = relayReview(machine());
    await decided(review, "one");
    review.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});
