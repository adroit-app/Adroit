// A session's gauges at the foot of its details, as Adroit draws them: how
// full its context is, and how much of its agent's account's limits is used.

import type { Digest } from "./digest.ts";
import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { accountGauges, sessionGauges } from "./gauges.ts";
import { gaugeLines, ticking } from "./gauges-view.ts";
import { agentLabel } from "./sessions.ts";
import { addedAbout, type GaugesView, type Subject, type WorkWatch } from "./work.ts";

export interface SessionUsage extends DetailView {
  /** Gives up the stream it watches the account on. */
  close(): void;
}

/**
 * The gauges named by `shows` of a session whose agent is `agent`: its account watched on the
 * work stream `open` opens, its context as `conversation` tells it.
 */
export function sessionUsage(
  agent: string,
  shows: readonly string[],
  open: () => WorkWatch,
  conversation?: (seen: (digest: Digest) => void) => () => void,
): SessionUsage {
  const drawn = element("div", {
    className: "details-usage",
    title: "Account limits and context utilization reported by the session's agent",
  });
  const view = element("div", { className: "session-usage" }, drawn);
  view.hidden = true;
  let context: Digest["context"] = null;
  let account: GaugesView | undefined;
  const redraw = ticking(drawn, () => {
    const shown = sessionGauges(context, account, Date.now(), shows);
    drawn.hidden = shown.lines.every((line) => line.length === 0);
    const named = agentLabel(agent);
    return gaugeLines(shown.lines, shown.link, `${named} usage settings`, named);
  });
  const subject: Subject = { kind: "account", agent };
  let work: WorkWatch | undefined;
  let stop: (() => void) | undefined;
  const hide = () => {
    view.hidden = true;
    stop?.();
    stop = undefined;
    work?.close();
    work = undefined;
  };
  return {
    element: view,
    show() {
      view.hidden = false;
      if (work) return;
      work = open();
      work.watch((seen) => {
        account = accountGauges(addedAbout(seen, subject));
        redraw();
      });
      work.look({ subjects: [subject], client: "web" });
      stop = conversation?.((digest) => {
        context = digest.context;
        redraw();
      });
    },
    hide,
    close: hide,
  };
}
