// Adroit's own task trees, as crates/protocol/src/timeline.rs keeps them.

import { type RecordChannel, recordReply } from "./json-reply.ts";

export type Status = "pending" | "in_progress" | "completed" | "blocked";
export interface Progress {
  pending: number;
  in_progress: number;
  completed: number;
  blocked: number;
}
export interface Task {
  id: string;
  parent: string | null;
  title: string;
  status: Status;
  weight: number;
  description: string | null;
  note: string | null;
}
export interface Revision {
  at_ms: number;
  task: string;
  title: string;
  from: Status | null;
  to: Status;
  weight: number;
  description: string | null;
  note: string | null;
  before: number;
  after: number;
}
export interface Tree {
  task: Task;
  status: Status;
  progress: Progress;
  leaves: number;
  leaves_done: number;
  started_ms: number;
  ended_ms: number | null;
  history: Revision[];
  children: Tree[];
}

type Reply = { op: "timeline"; trees: Tree[] } | { op: "refused"; reason: string };

export async function readTimeline(stream: RecordChannel, session: string): Promise<Tree[]> {
  const reply = await recordReply<Reply>(stream, { op: "read", session }, "timeline");
  if (reply.op === "refused") throw new Error(reply.reason);
  return reply.trees;
}

export function elapsed(tree: Pick<Tree, "started_ms" | "ended_ms">, now: number): string {
  const seconds = Math.floor(Math.max(0, (tree.ended_ms ?? now) - tree.started_ms) / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
