import type { TerminalChannel } from "@next-adroit/term";
import { TerminalView } from "@next-adroit/term";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { keysIn } from "./keys.ts";
import type { Shell } from "./shell.ts";
import { type Terminal, terminalName } from "./terminals.ts";
import { followTheme, keptFont } from "./theme.ts";
import { baseName } from "./tree-rows.ts";

export interface TerminalScreen {
  close(): void;
  update(terminal: Terminal): void;
  focus(): void;
  active(on: boolean): void;
}

export function terminalScreen(
  frame: Shell,
  machine: string,
  terminal: Terminal,
  channel: TerminalChannel,
  stop: () => Promise<void>,
  focused: () => boolean = () => true,
  submitted?: () => Promise<void>,
): TerminalScreen {
  const name = element("h1", { className: "terminal-name" });
  const cwd = element("span", { className: "terminal-cwd mono" });
  const status = element("p", { className: "terminal-view-status", role: "status" });
  status.hidden = true;
  const stopButton = element(
    "button",
    { type: "button", className: "terminal-stop", ariaLabel: "Stop terminal" },
    icon("x", 13),
    "Stop terminal",
  );
  const toolbar = element(
    "header",
    { className: "terminal-toolbar" },
    icon("terminal", 16),
    name,
    cwd,
    stopButton,
  );
  const viewport = element("div", { className: "terminal-surface" });
  // A window draws the name in its own bar, and the stop in its menu.
  const screen = element(
    "section",
    { className: "terminal-screen" },
    ...(frame.winbar ? [] : [toolbar]),
    viewport,
    status,
  );
  screen.dataset.terminalId = terminal.id;
  const view = new TerminalView(channel, keptFont().size, focused());
  followTheme(view);
  viewport.append(view.element);
  frame.center.replaceChildren(screen);
  frame.describes(true);
  let closed = false;
  let stopping = false;
  let stopped = false;
  const tell = (message: string, failed = false) => {
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle("failed", failed);
  };
  view.submitted = () => {
    void submitted?.().catch((error: unknown) => {
      if (!closed) tell(String(error), true);
    });
  };
  const update = (current: Terminal) => {
    terminal = stopped ? { ...current, running: false } : current;
    name.textContent = terminalName(terminal);
    cwd.textContent = terminal.cwd ?? "";
    cwd.title = terminal.cwd ?? "";
    stopButton.disabled = stopping || stopped || !terminal.running;
    frame.winbar?.({
      mark: icon("terminal", 13),
      name: terminalName(terminal),
      menu: () => [
        {
          label: "Copy name",
          run: () => void navigator.clipboard.writeText(terminalName(terminal)),
        },
        ...(stopButton.disabled
          ? []
          : [
              {
                label: "Stop terminal",
                keys: keysIn("session.stop", "terminal"),
                run: () => void stopTerminal(),
                last: true,
              },
            ]),
      ],
    });
    frame.crumbs([
      { icon: "device-desktop", text: machine },
      ...(terminal.worktree
        ? [
            {
              icon: "git-branch" as const,
              text: baseName(terminal.worktree),
              title: terminal.worktree,
            },
          ]
        : []),
      { icon: "terminal", text: terminalName(terminal) },
    ]);
    const facts = element("dl", { className: "terminal-facts" });
    for (const [key, value] of [
      ["State", terminal.running ? "Running" : "Ended"],
      ["Title", terminal.title],
      ["Program", terminal.program],
      ["Folder", terminal.cwd],
      ["Worktree", terminal.worktree],
      ["Workspace", terminal.workspace],
      ["Size", `${terminal.cols} × ${terminal.rows}`],
    ])
      if (value)
        facts.append(
          element("dt", {}, key ?? ""),
          element("dd", { className: key === "State" ? "" : "mono" }, value),
        );
    frame.details.replaceChildren(
      element("div", { className: "details-title" }, icon("terminal", 14), "Terminal"),
      facts,
    );
    if (!terminal.running && !stopping && !stopped) tell("Program ended");
  };
  const stopTerminal = async () => {
    stopping = true;
    stopButton.disabled = true;
    try {
      await stop();
      stopped = true;
      view.close();
      if (!closed) {
        update({ ...terminal, running: false });
        tell("Terminal stopped");
      }
    } catch (error) {
      if (!closed) tell(error instanceof Error ? error.message : String(error), true);
    } finally {
      stopping = false;
      if (!closed) stopButton.disabled = stopped || !terminal.running;
    }
  };
  stopButton.addEventListener("click", () => void stopTerminal());
  void view.ready
    .then(() => {
      if (!closed && focused() && frame.contentVisible()) view.focus();
    })
    .catch(() => {});
  void view.done.then((reason) => {
    if (closed || stopping || stopped) return;
    stopButton.disabled = !terminal.running;
    tell(reason ?? "Terminal view ended", reason !== undefined);
  });
  update(terminal);
  return {
    focus() {
      view.focus();
    },
    active(on) {
      view.resizeEnabled(on);
    },
    update(current) {
      if (!closed) update(current);
    },
    close() {
      closed = true;
      view.close();
    },
  };
}
