// Follows what a session and others say to each other.

import type { ImportedPage, Message, Page, Party } from "./correspondence.ts";
import { type Exchange, exchanges, Followed } from "./exchanges.ts";
import type { Proposal, RelayPage } from "./relays.ts";
import type { Policy, PolicyAction } from "./requests.ts";
import { problemOf, ShownWatch } from "./shown-watch.ts";

/** What a machine keeps of the sessions' messages, as one session may read and answer it. */
export interface MessageSource {
  messages(after: number): Promise<Page>;
  proposals(after: number): Promise<RelayPage>;
  /** Passes the proposal `id` on to the conversations `to`, or declines it for none. */
  decide(id: string, to: readonly string[] | null): Promise<void>;
  /** Asks the user whom a proposal for several goes to. */
  review?(id: string): void;
  policy(action: PolicyAction): Promise<Policy>;
  /** What was brought over from an Adroit before this one. */
  imported?(after?: number): Promise<ImportedPage>;
}

export interface Told {
  exchanges: readonly Exchange[];
  /** Who may ask the session for work; none until it is read. */
  policy: Policy | null;
  /** Whether there are messages brought over from an Adroit before this one. */
  imported: boolean;
  problem: string | null;
}

export class ExchangeWatch extends ShownWatch<Told> {
  readonly #messages: Followed<Message>;
  readonly #proposals: Followed<Proposal>;
  #imported = false;

  constructor(
    readonly source: MessageSource,
    /** Whether a party is the session followed. */
    readonly self: (party: Party) => boolean,
  ) {
    super({ exchanges: [], policy: null, imported: false, problem: null });
    this.#messages = new Followed(
      async (after) => {
        const page = await source.messages(after);
        this.#imported = page.has_imported ?? false;
        return { records: page.messages, next: page.next };
      },
      ({ delivery, kind, handling }) =>
        delivery.state === "failed" ||
        (delivery.state === "accepted" && (kind !== "request" || handling !== undefined)),
    );
    this.#proposals = new Followed(
      async (after) => {
        const page = await source.proposals(after);
        return { records: page.proposals, next: page.next };
      },
      (one) => one.decision.state !== "pending",
    );
  }

  async grant(sender: string, allowed: boolean | null): Promise<void> {
    await this.source.policy({ op: "grant", sender, allowed });
    await this.read();
  }

  async decide(id: string, to: readonly string[] | null): Promise<void> {
    await this.source.decide(id, to);
    await this.read();
  }

  protected async tell(close: boolean): Promise<Told> {
    try {
      const [messages, proposals, policy] = await Promise.all([
        this.#messages.read(),
        this.#proposals.read(),
        close ? this.source.policy({ op: "read" }) : this.told.policy,
      ]);
      return {
        exchanges: exchanges(this.self, messages, proposals),
        policy,
        imported: this.#imported,
        problem: null,
      };
    } catch (error) {
      return { ...this.told, problem: problemOf(error) };
    }
  }
}
