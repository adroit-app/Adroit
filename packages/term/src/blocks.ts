// The old desktop fills block elements geometrically so adjacent cells have no seams.
export type Part = readonly [number, number, number, number];
export interface Block {
  parts: Part[];
  alpha: number;
}

export function block(text: string): Block | undefined {
  const code = text.codePointAt(0) ?? 0;
  let parts: Part[];
  if (code === 0x2580) parts = [[0, 0, 1, 0.5]];
  else if (code >= 0x2581 && code <= 0x2588) parts = [[0, 1 - (code - 0x2580) / 8, 1, 1]];
  else if (code >= 0x2589 && code <= 0x258f) parts = [[0, 0, (0x2590 - code) / 8, 1]];
  else if (code === 0x2590) parts = [[0.5, 0, 1, 1]];
  else if (code >= 0x2591 && code <= 0x2593)
    return { parts: [[0, 0, 1, 1]], alpha: (code - 0x2590) / 4 };
  else if (code === 0x2594) parts = [[0, 0, 1, 0.125]];
  else if (code === 0x2595) parts = [[0.875, 0, 1, 1]];
  else {
    const mask = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14][code - 0x2596];
    if (mask === undefined) return undefined;
    const quarters: Part[] = [
      [0, 0, 0.5, 0.5],
      [0.5, 0, 1, 0.5],
      [0, 0.5, 0.5, 1],
      [0.5, 0.5, 1, 1],
    ];
    parts = quarters.filter((_, index) => (mask & (1 << index)) !== 0);
  }
  return { parts, alpha: 1 };
}
