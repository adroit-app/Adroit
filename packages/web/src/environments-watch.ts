// Following the environments a machine holds, as any window changes them.

import type { Environment, EnvironmentsReply } from "./environments.ts";
import type { JsonChannel } from "./sessions.ts";

/**
 * Tells `seen` the machine's environments, now and each time they change, and
 * `ended` once it tells no more, as a server that knows of none ends at once.
 */
export function watchEnvironments(
  stream: JsonChannel,
  seen: (environments: Environment[]) => void,
  ended: () => void,
): { close(): void } {
  let closed = false;
  const watching = async () => {
    try {
      await stream.sendJson({ op: "watch" });
      for (;;) {
        const reply = await stream.recvJson<EnvironmentsReply>();
        if (closed || reply === undefined || reply.op === "refused") return;
        if (reply.op === "environments") seen(reply.environments);
      }
    } catch (error) {
      if (!closed) console.debug("The machine's environments are not followed", error);
    } finally {
      stream.close();
      if (!closed) ended();
    }
  };
  void watching();
  return {
    close() {
      closed = true;
      stream.close();
    },
  };
}
