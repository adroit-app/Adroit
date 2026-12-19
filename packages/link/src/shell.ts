// Adroit Link through the desktop app's shell, which holds each link and
// stream for the page under a number. Messages go to the shell as raw bytes;
// a receive comes back with a first byte that says whether a message
// follows, so an ended stream is told apart from an empty message.

import { type CarriedStream, type Carrier, Link } from "./index.ts";

/** Asks the shell to run `command`, as Tauri's `invoke` does. */
export type Invoke = <T>(
  command: string,
  args?: Record<string, unknown> | Uint8Array,
  options?: { headers: Record<string, string> },
) => Promise<T>;

/** Links to the machine the desktop app runs on, through its shell. */
export async function linkHome(invoke: Invoke): Promise<Link> {
  return new Link(shellLink(await invoke<number>("link_home"), invoke));
}

/** Links to the machine at `address` whose key is `server`, as the shell paired with it. */
export async function linkMachine(invoke: Invoke, address: string, server: string): Promise<Link> {
  return new Link(shellLink(await invoke<number>("link_machine", { address, server }), invoke));
}

function shellLink(link: number, invoke: Invoke): Carrier {
  return {
    open: (name) => shellStream(invoke<number>("stream_open", { link, name }), invoke),
    closed: () => invoke<string>("link_closed", { link }),
    free: () => void invoke("link_free", { link }).catch(() => {}),
  };
}

function shellStream(opened: Promise<number>, invoke: Invoke): CarriedStream {
  // Kept from rejecting unseen: each use below waits on it and fails with it.
  opened.catch(() => {});
  const later = (command: string, args: Record<string, unknown> = {}) =>
    void opened.then((stream) => invoke(command, { stream, ...args })).catch(() => {});
  return {
    send: async (message) => {
      const stream = await opened;
      await invoke("stream_send", message, { headers: { stream: String(stream) } });
    },
    recv: async () => {
      const stream = await opened;
      const answer = new Uint8Array(await invoke<ArrayBuffer>("stream_recv", { stream }));
      return answer[0] === 1 ? answer.slice(1) : undefined;
    },
    finish: () => later("stream_finish"),
    reset: (reason) => later("stream_reset", { reason }),
    free: () => later("stream_free"),
  };
}
