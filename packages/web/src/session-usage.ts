// A session's gauges at the foot of its details, as Adroit draws them: how
// full its context is, and how much of its agent's account's limits is used.

import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import { accountGauges, sessionGauges } from "./gauges.ts";
import { gaugeLines, ticking } from "./gauges-view.ts";
import { agentLabel } from "./sessions.ts";
import { addedAbout, type GaugesView, type Subject, type WorkWatch } from "./work.ts";

export interface SessionUsage {
  element: HTMLElement;
  /** Gives up the stream it watches the account on. */
  close(): void;
}

/**
 * The gauges of a session whose agent is `agent`: its account watched on the
 * work stream `open` opens, its context as `conversation` tells it.
 */
export function sessionUsage(
  agent: string,
  open: () => WorkWatch,
  conversation?: (seen: (digest: Digest) => void) => () => void,
): SessionUsage {
  const drawn = element("div", {
    className: "details-usage",
    title: "Account limits and context utilization reported by the session's agent",
  });
  let context: Digest["context"] = null;
  let account: GaugesView | undefined;
  const redraw = ticking(drawn, () => {
    const shown = sessionGauges(context, account, Date.now());
    drawn.hidden = shown.lines.every((line) => line.length === 0);
    return gaugeLines(shown.lines, shown.link, `${agentLabel(agent)} usage settings`);
  });
  const subject: Subject = { kind: "account", agent };
  const work = open();
  work.watch((seen) => {
    account = accountGauges(addedAbout(seen, subject));
    redraw();
  });
  work.look({ subjects: [subject], client: "web" });
  const stop = conversation?.((digest) => {
    context = digest.context;
    redraw();
  });
  return {
    element: drawn,
    close() {
      stop?.();
      work.close();
    },
  };
}
