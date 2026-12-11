// What the desktop app's notifications carry, so that choosing one shows the
// conversation it tells of in the window that told of it.

/** A session a notification tells of. */
export interface Told {
  machine: string;
  session: string;
}

/** The `extra` of a notification telling of `told` from the window labelled `window`. */
export function noticeExtra(told: Told, window: string): Told & { window: string } {
  return { ...told, window };
}

/** The session to show for an `actionPerformed` the app reports, if it is a tap on this window's. */
export function tappedNotice(performed: unknown, window: string): Told | undefined {
  if (typeof performed !== "object" || performed === null) return undefined;
  const { actionId, notification } = performed as { actionId?: unknown; notification?: unknown };
  if (actionId !== "tap" || typeof notification !== "object" || notification === null)
    return undefined;
  const extra = (notification as { extra?: unknown }).extra;
  if (typeof extra !== "object" || extra === null) return undefined;
  const { machine, session, window: from } = extra as Record<string, unknown>;
  if (from !== window || typeof machine !== "string" || typeof session !== "string")
    return undefined;
  return { machine, session };
}
