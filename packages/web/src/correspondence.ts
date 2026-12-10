// The machine's own correspondence records, independent of ACP conversations.

import { type RecordChannel, recordReply } from "./json-reply.ts";

export interface Party {
  code: string;
  session: string;
  name: string | null;
  cwd: string;
}

export interface Message {
  sequence: number;
  kind?: "message" | "request" | "relayed";
  handling?: "message" | "work" | "information" | "user_words";
  relay?: { proposal: string; approved_at: number };
  id: string;
  sender: Party;
  recipient: Party;
  body: string;
  at: number;
  delivery:
    | { state: "pending" }
    | { state: "sending"; host: string; at: number }
    | { state: "accepted"; host: string; at: number; native_message: string | null }
    | { state: "failed"; host: string; at: number; reason: string }
    | { state: "uncertain"; host: string; at: number };
}

export interface Page {
  messages: Message[];
  next: number | null;
}

type Reply = ({ op: "messages" } & Page) | { op: "refused"; reason: string };

/** A page can exceed one Link message; its newline ends the JSON reply. */
export async function readCorrespondence(
  stream: RecordChannel,
  session: string,
  after = 0,
): Promise<Page> {
  const reply = await recordReply<Reply>(stream, { op: "list", session, after }, "correspondence");
  if (reply.op === "refused") throw new Error(reply.reason);
  return { messages: reply.messages, next: reply.next };
}
