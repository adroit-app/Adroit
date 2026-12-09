import type { Fetched } from "./work.ts";

export type WorktreeBase = "current" | "offered" | "revision";

/** Pass a base to its provider without interpreting the provider's revision syntax. */
export function worktreeBase(
  choice: WorktreeBase,
  revision: string,
  offered?: Fetched,
): Fetched | undefined {
  if (choice === "current") return undefined;
  if (choice === "offered") {
    if (!offered) throw new Error("The offered base is no longer available");
    return offered;
  }
  const value = revision.trim();
  if (!value) throw new Error("Enter a base revision");
  return { kind: "revision", revision: value };
}
