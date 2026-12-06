// Finding a file of a session's repository by what of its path is typed.

/** The most files offered at once; more are reached by typing more. */
const OFFERED = 50;

export interface Found {
  found: string[];
  /** How many more match than are offered. */
  more: number;
}

/**
 * The `files` whose path holds every word of `typed`, in any case: those
 * whose name holds the last word first, then the shorter paths.
 */
export function findFiles(files: readonly string[], typed: string): Found {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const last = words.at(-1);
  if (last === undefined) return { found: [], more: 0 };
  const ranked = files
    .filter((file) => {
      const lower = file.toLowerCase();
      return words.every((word) => lower.includes(word));
    })
    .map((file) => {
      const name = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
      return { file, named: name.includes(last) ? 0 : 1 };
    })
    .sort((a, b) => a.named - b.named || a.file.length - b.file.length);
  return {
    found: ranked.slice(0, OFFERED).map((one) => one.file),
    more: Math.max(0, ranked.length - OFFERED),
  };
}
