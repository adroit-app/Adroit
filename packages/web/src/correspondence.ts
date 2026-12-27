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
  kind?: "message" | "request" | "relayed" | "notice";
  handling?: "message" | "work" | "information" | "user_words" | "parent" | "notice";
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
  has_imported?: boolean;
}

export interface ImportedParty {
  id: string;
  code: string;
  agent: string;
  name: string;
  cwd: string;
}
export type ImportedOperation =
  | {
      op: "add";
      id: string;
      parent?: string | null;
      title: string;
      status?: import("./timeline.ts").Status | null;
      weight?: number | null;
      description?: string | null;
      note?: string | null;
    }
  | {
      op: "update";
      id: string;
      title?: string | null;
      status?: import("./timeline.ts").Status | null;
      weight?: number | null;
      description?: string | null;
      note?: string | null;
    }
  | { op: "remove"; id: string };
export type ImportedContent =
  | { kind: "opener"; parent: ImportedParty; child: ImportedParty }
  | {
      kind: "message";
      sender: ImportedParty | null;
      outside: string | null;
      recipient: ImportedParty;
      message_kind: string;
      body: string;
      delivered: boolean;
      delivered_at: number | null;
    }
  | {
      kind: "relay";
      proposer: ImportedParty;
      recipients: ImportedParty[];
      body: string;
      decision: "approved" | "declined" | null;
      decided_at: number | null;
    }
  | { kind: "timeline"; conversation: ImportedParty; ops: ImportedOperation[] }
  | { kind: "grant"; sender: ImportedParty; recipient: ImportedParty; allowed: boolean };
export type ImportedRecord = {
  sequence: number;
  source: string;
  key: string;
  at: number | null;
} & ImportedContent;
export interface ImportedPage {
  records: ImportedRecord[];
  next: number | null;
}

export async function readImportedHistory(
  stream: RecordChannel,
  session: string,
  after = 0,
): Promise<ImportedPage> {
  const reply = await recordReply<
    ({ op: "imported" } & ImportedPage) | { op: "refused"; reason: string }
  >(stream, { op: "imported", session, after }, "imported history");
  if (reply.op === "refused") throw new Error(reply.reason);
  return { records: reply.records, next: reply.next };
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
  return {
    messages: reply.messages,
    next: reply.next,
    ...(reply.has_imported === undefined ? {} : { has_imported: reply.has_imported }),
  };
}
