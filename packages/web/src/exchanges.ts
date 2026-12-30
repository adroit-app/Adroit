// What a session and others said to each other, told by the other session:
// their messages, the work they asked for, and the user's words one wanted to
// pass to the other.

import type { Message, Party } from "./correspondence.ts";
import type { Proposal } from "./relays.ts";
import type { Policy } from "./requests.ts";

export interface Said {
  id: string;
  /** Whether the session said it, rather than the other one. */
  ours: boolean;
  /**
   * `work` and `information` are work asked for, and how it was taken up;
   * `yours` are the user's words, `parent` those of the session that speaks
   * for the user, and `notice` what the machine told a parent of its child.
   */
  as: "message" | "work" | "information" | "yours" | "parent" | "notice";
  body: string;
  at: number;
  /**
   * `proposed` waits for the user to pass it on, `declined` was not passed
   * on, and `missed` was, to a session that could not take it.
   */
  state: "sent" | "waiting" | "uncertain" | "failed" | "proposed" | "declined" | "missed";
  reason: string | null;
  /** The proposal it is, while it waits for the user. */
  proposal?: Proposal;
}

export interface Exchange {
  peer: Party;
  said: Said[];
  /** How much of it waits for the user. */
  waiting: number;
}

/** What the conversation that is `self` said with each other one, the last spoken with first. */
export function exchanges(
  self: (party: Party) => boolean,
  messages: readonly Message[],
  proposals: readonly Proposal[],
): Exchange[] {
  const told = new Map<string, Exchange>();
  const add = (peer: Party, said: Said) => {
    const had = told.get(peer.code) ?? { peer, said: [], waiting: 0 };
    had.said.push(said);
    if ((had.said.at(-2)?.at ?? 0) <= said.at) had.peer = peer;
    if (said.state === "proposed") had.waiting++;
    told.set(peer.code, had);
  };
  for (const message of messages) {
    // What Adroit told the conversation of itself is no word with another.
    if (message.sender.code === message.recipient.code) continue;
    const ours = self(message.sender);
    const { delivery } = message;
    add(ours ? message.recipient : message.sender, {
      id: message.id,
      ours,
      as: takenAs(message),
      body: message.body,
      at: message.at,
      state:
        delivery.state === "accepted"
          ? "sent"
          : delivery.state === "failed" || delivery.state === "uncertain"
            ? delivery.state
            : "waiting",
      reason: delivery.state === "failed" ? delivery.reason : null,
    });
  }
  for (const proposal of proposals) {
    const ours = self(proposal.proposer);
    for (const recipient of proposal.recipients) {
      if (self(recipient) === ours) continue;
      const state = standing(proposal, recipient);
      if (state === undefined) continue;
      add(ours ? recipient : proposal.proposer, {
        id: `${proposal.id} ${recipient.code}`,
        ours,
        as: "yours",
        body: proposal.body,
        at: proposal.at,
        state,
        reason: null,
        ...(state === "proposed" ? { proposal } : {}),
      });
    }
  }
  const last = (one: Exchange) => one.said.at(-1)?.at ?? 0;
  for (const one of told.values()) one.said.sort((a, b) => a.at - b.at);
  return [...told.values()].sort((a, b) => last(b) - last(a));
}

function takenAs({ kind, handling }: Message): Said["as"] {
  if (kind === "relayed") return "yours";
  if (kind === "notice") return "notice";
  if (handling === "parent") return "parent";
  if (kind !== "request") return "message";
  return handling === "information" ? "information" : "work";
}

/** How `proposal` stands for `recipient`; none when it became a message, or was not for it after all. */
function standing(proposal: Proposal, recipient: Party): Said["state"] | undefined {
  const { decision } = proposal;
  if (decision.state === "pending") return "proposed";
  if (decision.state === "declined") return "declined";
  return decision.missed.some((one) => one.code === recipient.code) ? "missed" : undefined;
}

/** Whether `code` may ask for work unless the user said otherwise. */
function asksByDefault({ opened_by, parent }: Policy, code: string): boolean {
  return opened_by?.code === code || parent?.code === code;
}

/** Whether `code` may ask the session `policy` is of for work. */
export function mayAsk(policy: Policy, code: string): boolean {
  return (
    policy.requesters.find((one) => one.sender.code === code)?.allowed ??
    asksByDefault(policy, code)
  );
}

/** The choice to keep for `code` to be `allowed`; none when that holds without one. */
export function grantFor(policy: Policy, code: string, allowed: boolean): boolean | null {
  return allowed === asksByDefault(policy, code) ? null : allowed;
}

/**
 * Records kept in a sequence that only grows: read whole once, then from the
 * first that may still change.
 */
export class Followed<Record extends { sequence: number }> {
  #kept: readonly Record[] = [];

  constructor(
    readonly page: (after: number) => Promise<{ records: Record[]; next: number | null }>,
    readonly settled: (record: Record) => boolean,
  ) {}

  async read(): Promise<readonly Record[]> {
    const open = this.#kept.findIndex((one) => !this.settled(one));
    const records = open === -1 ? [...this.#kept] : this.#kept.slice(0, open);
    for (let after: number | null = records.at(-1)?.sequence ?? 0; after !== null; ) {
      const page = await this.page(after);
      records.push(...page.records);
      after = page.next;
    }
    this.#kept = records;
    return records;
  }
}
