// The page's link to the Neovim the desktop app runs beside it, for prompts
// written through adroit-chat's Neovim input.

import type { NeovimLink, NeovimNotice } from "@adroit-app/chat-ui/prompt-neovim";

/** The event the desktop app tells this window's Neovim notices by. */
export const NEOVIM_EVENT = "neovim";

/** How the link reaches the desktop app: its commands, and the notices it tells this window. */
export interface NeovimTransport {
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  subscribe(handler: (notice: NeovimNotice) => void): Promise<() => void>;
}

/**
 * The link, already hearing the app's notices, so that none an editor tells
 * as it opens is missed.
 */
export async function neovimLink(transport: NeovimTransport): Promise<NeovimLink> {
  const handlers = new Set<(notice: NeovimNotice) => void>();
  await transport.subscribe((notice) => {
    for (const handler of [...handlers]) handler(notice);
  });
  return {
    ask: (request) => transport.invoke("neovim", { request }),
    listen(handler) {
      // A wrapper of its own, so the same handler listening twice is stopped once each.
      const listening = (notice: NeovimNotice) => handler(notice);
      handlers.add(listening);
      return () => handlers.delete(listening);
    },
  };
}
