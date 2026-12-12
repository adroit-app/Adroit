/**
 * Why `error` happened, as a sentence a user reads: without `Error:`, and
 * without the name of the program that passed the reason on.
 */
export function reasonOf(error: unknown): string {
  const said = (error instanceof Error ? error.message : String(error))
    .replace(/^adroit-next: /, "")
    .trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}
