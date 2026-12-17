// User-reviewed words are distinct from peer messages and native permissions.

import type { Link } from "@next-adroit/link";
import type { Party } from "./correspondence.ts";
import { type RecordChannel, recordReply } from "./json-reply.ts";

export interface Relayed {
  proposal: string;
  approved_at: number;
  quoted?: boolean;
}
export type Decision =
  | { state: "pending" }
  | { state: "declined"; at: number }
  | {
      state: "approved";
      at: number;
      selected: string[];
      sent: string[];
      missed: Party[];
      // Sent without review: the words repeat a prompt the user typed.
      quoted?: boolean;
    };
export interface Proposal {
  sequence: number;
  id: string;
  proposer: Party;
  recipients: Party[];
  body: string;
  at: number;
  decision: Decision;
}
export interface RelayPage {
  proposals: Proposal[];
  next: number | null;
  pending: number;
}
export type RelayRequest =
  | { op: "count" }
  | { op: "pending"; after?: number }
  | { op: "list"; session: string; after?: number }
  | { op: "read"; id: string }
  | { op: "approve"; id: string; to: string[] }
  | { op: "decline"; id: string }
  | { op: "wrote"; terminal: string };
export type RelayReply =
  | { op: "count"; pending: number }
  | ({ op: "proposals" } & RelayPage)
  | { op: "proposal"; proposal: Proposal }
  | { op: "written"; conversation: string | null }
  | { op: "refused"; reason: string };
export type RelayAnswer = Exclude<RelayReply, { op: "refused" }>;

export async function relayReply(
  stream: RecordChannel,
  request: RelayRequest,
): Promise<RelayAnswer> {
  const reply = await recordReply<RelayReply>(stream, request, "relay review");
  if (reply.op === "refused") throw new Error(reply.reason);
  return reply;
}

/** The tiny gesture receipt fits one Link message; it is not an approval. */
export async function noteTerminalInput(link: Pick<Link, "ask">, terminal: string): Promise<void> {
  const reply = await link.ask<RelayReply>("relays", { op: "wrote", terminal });
  if (reply.op === "refused") throw new Error(reply.reason);
  if (reply.op !== "written") throw new Error("The machine did not record the native input.");
}
