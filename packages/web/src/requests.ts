// Work grants belong to the user, independently of native agent permissions.

import type { Party } from "./correspondence.ts";
import { type RecordChannel, recordReply } from "./json-reply.ts";

export interface Policy {
  settings: { enabled: boolean; requests: boolean };
  opened_by: Party | null;
  requesters: { sender: Party; allowed: boolean; choice: boolean | null }[];
}
export type PolicyAction =
  | { op: "read" }
  | { op: "grant"; sender: string; allowed: boolean | null }
  | { op: "configure"; key: "enabled" | "requests"; value: boolean };
export type PolicyRequest = PolicyAction & { session: string };
export type PolicyReply = ({ op: "policy" } & Policy) | { op: "refused"; reason: string };

export async function requestPolicy(
  stream: RecordChannel,
  request: PolicyRequest,
): Promise<Policy> {
  const reply = await recordReply<PolicyReply>(stream, request, "work-request policy");
  if (reply.op === "refused") throw new Error(reply.reason);
  return reply;
}
