// Adroit's own task trees, as crates/protocol/src/timeline.rs keeps them.

import { type RecordChannel, recordReply } from "./json-reply.ts";
import { problemOf, ShownWatch } from "./shown-watch.ts";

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

/** What is left of a goal, in short. */
export interface Ahead {
  /** The steps under way or blocked, then those to come, in the plan's order, as many as fit. */
  next: Tree[];
  /** How many more steps are to come. */
  more: number;
  done: number;
}

/** What `goal` has left to do, `most` of it named. */
export function ahead(goal: Tree, most: number): Ahead {
  const leaves = goal.children.flatMap(leavesOf);
  const left = leaves.filter((one) => one.status !== "completed");
  const now = left.filter((one) => one.status !== "pending");
  const next = [...now, ...left.filter((one) => one.status === "pending")].slice(
    0,
    Math.max(most, now.length),
  );
  return { next, more: left.length - next.length, done: leaves.length - left.length };
}

// A completed step counts whole, whatever its own steps say.
function leavesOf(tree: Tree): Tree[] {
  return tree.children.length === 0 || tree.status === "completed"
    ? [tree]
    : tree.children.flatMap(leavesOf);
}

/** The goals of `trees` not finished yet, the last one set first. */
export function unfinished(trees: readonly Tree[]): Tree[] {
  return trees.filter((tree) => tree.status !== "completed").reverse();
}

export interface Plan {
  trees: readonly Tree[];
  problem: string | null;
}

/** Follows the plan `source` reads. */
export class PlanWatch extends ShownWatch<Plan> {
  constructor(readonly source: () => Promise<Tree[]>) {
    super({ trees: [], problem: null });
  }

  protected async tell(): Promise<Plan> {
    try {
      return { trees: await this.source(), problem: null };
    } catch (error) {
      return { ...this.told, problem: problemOf(error) };
    }
  }
}
