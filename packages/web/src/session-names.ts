// A name on a prompt's first line is saved independently of delivering the
// prompt, so a slow name save cannot let cancel overtake prompt.

import type { SessionChat } from "@next-adroit/chat";
import { firstLineName } from "./sessions.ts";

export function namePrompts(
  send: SessionChat["prompt"],
  rename: (title: string) => Promise<void>,
  failed: (error: unknown) => void,
): SessionChat["prompt"] {
  return (request) => {
    const sent = send(request);
    // Sent again, it named the session when it was first sent.
    const title = request.sentAs === undefined ? firstLineName(request.prompt) : undefined;
    if (title !== undefined) void rename(title).catch(failed);
    return sent;
  };
}
