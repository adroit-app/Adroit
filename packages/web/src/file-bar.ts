// The bar of a pane showing a file, in its viewer or an editor: the way back
// to the session it was opened from, and the way between the two.

import { element } from "./dom.ts";
import { describedBy, type Resource } from "./layout.ts";
import type { Shell, Winbar } from "./shell.ts";

export interface FileBar {
  /** The pane, whose bar keeps what is offered beside what its view says. */
  readonly pane: Shell;
  /** The session the file was opened from. */
  readonly from: Resource | undefined;
  /** Follows the pane to `resource`, the same file opened from elsewhere. */
  opened(resource: Resource): void;
  /** Offers `run`, once at a time, as the way to the file's other view. */
  offer(label: string, run: () => Promise<void> | void): void;
}

export function fileBar(
  pane: Shell,
  resource: Resource,
  back: (session: Resource) => void,
): FileBar {
  let from = describedBy(resource);
  let said: Winbar | undefined;
  let other: HTMLButtonElement | undefined;
  const button = (label: string, run: () => void) => {
    const made = element("button", { type: "button", className: "winbar-back" }, label);
    made.addEventListener("click", run);
    return made;
  };
  const leading = button("Back to the session", () => from && back(from));
  const drawn = (bar: Winbar): Winbar => ({
    ...bar,
    extra: [...(bar.extra ?? []), ...(from ? [leading] : []), ...(other ? [other] : [])],
  });
  const draw = () => said && pane.winbar?.(drawn(said));
  const { winbar } = pane;
  return {
    pane: winbar
      ? {
          ...pane,
          winbar(bar) {
            said = bar;
            return winbar(drawn(bar));
          },
        }
      : pane,
    get from() {
      return from;
    },
    opened(now) {
      from = describedBy(now);
      draw();
    },
    offer(label, run) {
      const made = button(label, () => {
        made.disabled = true;
        void Promise.resolve(run()).finally(() => {
          made.disabled = false;
        });
      });
      other = made;
      draw();
    },
  };
}
