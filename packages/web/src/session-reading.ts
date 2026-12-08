// The completion a window has actually shown, never one still opening.

import type { Session } from "./sessions.ts";

export function readTarget(
  session: Session | undefined,
  rendered: boolean,
  visible: boolean,
  focused: boolean,
): { id: string; through: number } | undefined {
  if (!rendered || !visible || !focused || !session?.unread || !session.completed) return undefined;
  return { id: session.id, through: session.completed };
}
