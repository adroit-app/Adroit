// The sessions of a machine as the chat names them in the messages between
// sessions: finding the one a message names, and opening it.

import type { NamedPeer } from "@adroit/chat";
import type { Peer } from "@adroit-app/chat-core";
import type { Session } from "./sessions.ts";

/** The latest session of the conversation `named` names, by its code or the id of any session in it. */
function latest(sessions: readonly Session[], named: string): Session | undefined {
  const code = sessions.find((one) => one.id === named)?.code ?? named;
  // A conversation that was continued keeps its code, in a session listed later.
  return sessions.findLast((one) => one.code === code) ?? sessions.find((one) => one.id === named);
}

export function namedPeer(sessions: () => readonly Session[]): NamedPeer {
  return (named) => {
    const found = latest(sessions(), named);
    return found?.code ? { id: found.id, code: found.code, name: found.title ?? null } : undefined;
  };
}

/** Brings the session a message was exchanged with forward, or tells that it is `gone`. */
export function openPeer(
  sessions: () => readonly Session[],
  bringForward: (id: string) => void,
  gone: (peer: Peer) => void,
): (peer: Peer) => void {
  return (peer) => {
    const found = latest(sessions(), peer.code) ?? latest(sessions(), peer.id);
    if (found) bringForward(found.id);
    else gone(peer);
  };
}
