import type { Link } from "@next-adroit/link";
import { TerminalView } from "@next-adroit/term";
import { element } from "./dom.ts";
import { noteTerminalInput } from "./relays.ts";
import { agentLabel, type Session, type SessionsReply } from "./sessions.ts";
import type { TerminalsReply } from "./terminals.ts";
import { followTheme, keptFont } from "./theme.ts";

/** A terminal attachment has a window's lifetime; its writer belongs to the machine. */
export function nativeSession(
  link: Link,
  initial: Session,
  supported: boolean,
  focused: () => boolean,
  changed: () => void,
  returned: (session: Session) => Promise<void>,
) {
  let session = initial;
  let terminal: string | undefined;
  let view: TerminalView | undefined;
  let closed = false;
  let busy = false;
  let checking = false;
  let ended = false;
  let recovery = 0;
  let recoverUntil = Date.now() + 25_000;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  const problem = element("span", { className: "problem", role: "status" });
  const open = element("button", { type: "button", className: "tab-action" }, "Open in terminal");
  const controls = element("div", { className: "native-controls" }, open, problem);
  const back = element("button", { type: "button", className: "terminal-stop" }, "Return to chat");
  const status = element("p", { className: "terminal-view-status", role: "status" });
  const viewport = element("div", { className: "terminal-surface" });
  const region = element(
    "section",
    { className: "native-conversation terminal-screen", hidden: true },
    viewport,
    status,
  );

  const draw = () => {
    open.hidden = terminal !== undefined && view !== undefined && !ended;
    controls.hidden = !supported && terminal === undefined;
    open.textContent = terminal !== undefined ? "Reconnect terminal" : "Open in terminal";
    open.title = "The conversation in the agent's own terminal screen";
    open.disabled =
      checking ||
      busy ||
      (terminal === undefined &&
        session.running &&
        session.state !== "idle" &&
        session.state !== "sleeping");
    back.disabled = busy || terminal === undefined;
    changed();
    view?.resizeEnabled(focused() && !region.hidden);
  };
  const fail = (error: unknown) => {
    if (closed) return;
    const text = error instanceof Error ? error.message : String(error);
    problem.textContent = text;
    status.textContent = text;
  };
  const returnToChat = async () => {
    if (closed || busy || terminal === undefined) return;
    recovery++;
    checking = false;
    clearTimeout(recoveryTimer);
    busy = true;
    problem.textContent = "";
    status.textContent = "Returning to chat…";
    draw();
    try {
      const reply = await link.ask<SessionsReply>("sessions", {
        op: "return_native",
        id: session.id,
        terminal,
      });
      if (reply.op === "refused") throw new Error(reply.reason);
      if (reply.op !== "started") throw new Error("The machine did not continue the conversation");
      if (closed) return;
      await returned(reply.session);
      if (closed) return;
      session = reply.session;
      view?.close();
      view = undefined;
      terminal = undefined;
      viewport.replaceChildren();
      region.hidden = true;
      problem.textContent = "";
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      if (!closed) draw();
    }
  };
  const attach = (id: string) => {
    view?.close();
    terminal = id;
    ended = false;
    region.dataset.terminalId = id;
    const attached = new TerminalView(link.open(`terminal/${id}`), keptFont().size, false);
    followTheme(attached);
    attached.submitted = () => {
      void noteTerminalInput(link, id).catch(fail);
    };
    view = attached;
    viewport.replaceChildren(attached.element);
    status.textContent = "The native interface owns this conversation until it exits.";
    problem.textContent = "";
    draw();
    void attached.ready
      .then(() => {
        if (!closed && view === attached && focused() && !region.hidden) attached.focus();
      })
      .catch(() => {});
    void attached.done.then(async (reason) => {
      if (closed || view !== attached) return;
      ended = true;
      draw();
      if (reason !== undefined) fail(reason);
      // An attachment ending is not proof that its writer ended. Confirm
      // against the machine, then let its generation lock authorize return.
      try {
        const reply = await link.ask<TerminalsReply>("terminals", { op: "list" });
        if (closed || view !== attached) return;
        if (reply.op === "refused") throw new Error(reply.reason);
        if (
          reply.op === "terminals" &&
          !reply.terminals.some((one) => one.id === id && one.running)
        )
          await returnToChat();
        else status.textContent = "The terminal is still running. Reconnect to continue.";
      } catch (error) {
        fail(error);
      }
    });
  };
  const openNative = () => {
    if (busy || checking || closed) return;
    if (terminal !== undefined) {
      attach(terminal);
      return;
    }
    if (!session.running && session.state !== "sleeping") {
      recoverUntil = Date.now() + 25_000;
      void recover();
      return;
    }
    busy = true;
    problem.textContent = "";
    draw();
    void link
      .ask<SessionsReply>("sessions", { op: "native", id: session.id, cols: 80, rows: 24 })
      .then((reply) => {
        if (closed) return;
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op !== "native" || reply.terminal === null)
          throw new Error("The machine did not open a native terminal");
        attach(reply.terminal);
      })
      .catch(fail)
      .finally(() => {
        busy = false;
        if (!closed) draw();
      });
  };
  open.addEventListener("click", openNative);
  back.addEventListener("click", () => {
    void returnToChat();
  });
  const recover = () => {
    if (closed || checking || busy || terminal !== undefined) return Promise.resolve();
    clearTimeout(recoveryTimer);
    checking = true;
    draw();
    const source = session.id;
    const generation = ++recovery;
    return link
      .ask<SessionsReply>("sessions", { op: "native_status", id: source })
      .then(async (reply) => {
        if (closed || generation !== recovery || session.id !== source) return;
        if (reply.op === "refused") throw new Error(reply.reason);
        if (reply.op === "native" && reply.terminal !== null) {
          terminal = reply.terminal;
          draw();
          const listed = await link.ask<TerminalsReply>("terminals", { op: "list" });
          if (
            closed ||
            generation !== recovery ||
            session.id !== source ||
            terminal !== reply.terminal
          )
            return;
          if (listed.op === "refused") throw new Error(listed.reason);
          if (
            listed.op === "terminals" &&
            !listed.terminals.some((one) => one.id === terminal && one.running)
          )
            await returnToChat();
          else attach(reply.terminal);
        }
      })
      .catch((error) => {
        if (generation === recovery) fail(error);
      })
      .finally(() => {
        if (generation !== recovery) return;
        checking = false;
        if (!closed) {
          draw();
          // A committed host can appear released before its terminal has been
          // registered. Recover that finite preparation window after reconnect.
          if (terminal === undefined && session.released && Date.now() < recoverUntil)
            recoveryTimer = setTimeout(() => {
              void recover();
            }, 500);
        }
      });
  };
  const ready = Promise.resolve().then(recover);
  return {
    element: region,
    controls,
    ready,
    active: () => terminal !== undefined,
    /** What opening the conversation in the agent's own terminal is now, when it can be. */
    offered(): { label: string; run(): void; disabled: boolean } | undefined {
      if (open.hidden || controls.hidden) return undefined;
      const where = `${agentLabel(session.agent)}'s terminal`;
      return {
        label: terminal !== undefined ? `Reconnect to ${where}` : `Open in ${where}`,
        run: openNative,
        disabled: open.disabled,
      };
    },
    /** Takes the conversation back from the agent's terminal into the chat. */
    back(): void {
      void returnToChat();
    },
    /** Whether going back to the chat can be asked now. */
    backable: () => !back.disabled,
    /** What went wrong last, said where the window shows its problems. */
    problem,
    update(next: Session, available = supported) {
      session = next;
      supported = available;
      draw();
      if (session.released && Date.now() < recoverUntil) void recover();
    },
    focus() {
      if (!region.hidden) view?.focus();
    },
    resize(on: boolean) {
      view?.resizeEnabled(on && !region.hidden);
    },
    close() {
      closed = true;
      recovery++;
      clearTimeout(recoveryTimer);
      view?.close();
    },
  };
}
