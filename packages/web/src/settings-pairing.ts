// The machine's Accept connections page: allowing devices to pair with it,
// approving each with the code it shows, and forgetting those paired, as
// Adroit's Accept connections page does. Any already authenticated window
// can manage devices; agents cannot.

import { element } from "./dom.ts";
import { byUse, keepDrawn, usedWhen } from "./paired-devices.ts";
import { codeField } from "./pairing-code.ts";
import {
  action,
  said as saidLine,
  settingGroup,
  settingRow,
  settingsNote,
} from "./settings-form.ts";

export interface Waiting {
  id: number;
  name: string;
  client: string;
}

export interface Peer {
  client: string;
  name: string;
  /** When it paired and when it last was linked, in milliseconds since the Unix epoch, where known. */
  paired_ms?: number;
  linked_ms?: number;
  /** Whether it is linked now. */
  linked?: boolean;
  /** Whether it is the device that asks. */
  yours?: boolean;
}

export type PairingRequest =
  | { op: "open"; seconds: number }
  | { op: "close" }
  | { op: "waiting" }
  | { op: "status" }
  | { op: "approve"; id: number; code: string }
  | { op: "reject"; id: number }
  | { op: "peers" }
  | { op: "forget"; client: string };

export type PairingReply =
  | { op: "done" }
  | { op: "status"; open: boolean; requests: Waiting[]; attempts: Waiting[] }
  | { op: "waiting"; requests: Waiting[] }
  | { op: "paired"; client: string }
  | { op: "peers"; peers: Peer[] }
  | { op: "refused"; reason: string };

export type AskPairing = (request: PairingRequest) => Promise<PairingReply>;

/** How long pairing stays open once allowed. */
const OPEN_SECONDS = 10 * 60;
/** How often the waiting requests and the paired devices are read while the page is shown. */
const POLL_MS = 2000;

/** What to tell of a reply that was not what was asked for, or of a stream the machine would not take. */
export function pairingProblem(reply: PairingReply | unknown, machine: string): string {
  if (
    typeof reply === "object" &&
    reply !== null &&
    "op" in reply &&
    reply.op === "refused" &&
    "reason" in reply &&
    typeof reply.reason === "string"
  )
    return reply.reason;
  return `Could not read pairing on ${machine}. Reconnect to the machine and try again.`;
}

async function asking(ask: AskPairing, request: PairingRequest): Promise<PairingReply | Error> {
  try {
    return await ask(request);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

const short = (client: string) => (client.length > 16 ? `${client.slice(0, 16)}…` : client);

export function pairingPage(machine: string, ask: AskPairing): HTMLElement {
  const body = element("div", { className: "settings-general" }, settingsNote("Reading…"));
  const pairGroup = element("div");
  const peersGroup = element("div");
  const pairSaid = saidLine();

  let open = false;
  // Bumped whenever pairing opens or closes, so an answer to a request made
  // before that is dropped instead of drawing a state the machine left.
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Kept by id, so a code being typed survives the list being read again.
  const rows = new Map<number, HTMLElement>();
  // The machine takes a request off its list as soon as it is approved, before
  // the code is checked; its row stays until that answer comes.
  const approving = new Set<number>();
  const requestRows = element("div", { className: "settings-requests" });

  const isOpen = () => open;
  const told = (text: string, wrong: boolean) => {
    pairSaid.classList.toggle("wrong", wrong);
    pairSaid.textContent = text;
  };
  const shift = (next: boolean) => {
    generation += 1;
    open = next;
    drawPair();
  };
  const dropRow = (id: number) => {
    rows.get(id)?.remove();
    rows.delete(id);
    drawEmpty();
  };

  // Reads the paired devices again, once they were first drawn.
  let refreshPeers = () => {};
  const peersTell = (reply: PairingReply | Error) =>
    reply instanceof Error || reply.op !== "peers"
      ? pairingProblem(reply, machine)
      : JSON.stringify(
          byUse(reply.peers).map((peer) => [
            peer.client,
            peer.name,
            peer.yours,
            usedWhen(peer, Date.now()),
          ]),
        );
  const drawPeers = (reply: PairingReply | Error) => {
    if (reply instanceof Error || reply.op !== "peers") {
      peersGroup.replaceChildren(settingsNote(pairingProblem(reply, machine)));
      return;
    }
    peersGroup.replaceChildren(
      settingGroup(
        "Paired devices",
        ...(reply.peers.length === 0
          ? [settingRow({ label: "None yet" })]
          : byUse(reply.peers).map((peer) => {
              const forgetSaid = saidLine();
              const forget = action("x", "Forget", () => {
                forget.disabled = true;
                void asking(ask, { op: "forget", client: peer.client }).then((done) => {
                  forget.disabled = false;
                  if (done instanceof Error || done.op !== "done") {
                    forgetSaid.classList.add("wrong");
                    forgetSaid.textContent = pairingProblem(done, machine);
                    return;
                  }
                  refreshPeers();
                });
              });
              forget.title = `Forget ${peer.name}; it must pair again to link`;
              const row = settingRow(
                {
                  label: peer.yours ? `${peer.name} (this device)` : peer.name,
                  hint: usedWhen(peer, Date.now()),
                  said: forgetSaid,
                },
                forget,
              );
              // Two devices can tell the same name; the key tells them apart.
              row.title = `Key ${peer.client}`;
              return row;
            })),
      ),
    );
  };

  const requestRow = (request: Waiting): HTMLElement => {
    const rowSaid = saidLine();
    const code = codeField(`Code shown on ${request.name}`, (whole) => {
      pair.disabled = !whole;
    });
    const controls = () => [code.element, pair, refuse];
    const pair = action("check", "Pair", () => {
      const typed = code.code();
      if (typed === undefined || approving.has(request.id)) return;
      approving.add(request.id);
      for (const one of controls()) one.disabled = true;
      const at = generation;
      void asking(ask, { op: "approve", id: request.id, code: typed }).then((reply) => {
        approving.delete(request.id);
        const paired = !(reply instanceof Error) && reply.op === "paired";
        if (paired) refreshPeers();
        if (at !== generation) return;
        if (!paired) {
          dropRow(request.id);
          told(
            `Not paired with ${request.name}: ${pairingProblem(reply, machine)}. If it still asks, it shows a new code.`,
            true,
          );
          return;
        }
        shift(false);
        told(
          `Paired ${request.name}. Pairing is closed now; allow it again to pair another device.`,
          false,
        );
      });
    });
    pair.disabled = true;
    code.element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) pair.click();
    });
    const refuse = action("x", "Refuse", () => {
      refuse.disabled = true;
      void asking(ask, { op: "reject", id: request.id }).then((reply) => {
        refuse.disabled = false;
        if (reply instanceof Error || reply.op !== "done") {
          rowSaid.classList.add("wrong");
          rowSaid.textContent = pairingProblem(reply, machine);
          return;
        }
        dropRow(request.id);
      });
    });
    return settingRow(
      { label: request.name, hint: `Key ${short(request.client)}`, said: rowSaid },
      ...controls(),
    );
  };

  const empty = settingRow({
    label: "No request yet",
    hint: "A request shows here as soon as the other device asks.",
  });
  const drawEmpty = () => {
    if (rows.size === 0) requestRows.replaceChildren(empty);
    else empty.remove();
  };

  const poll = async (at: number) => {
    timer = undefined;
    if (at !== generation || !body.isConnected) return;
    const reply = await asking(ask, { op: "status" });
    if (at !== generation || !body.isConnected) return;
    if (reply instanceof Error || reply.op !== "status") {
      told(pairingProblem(reply, machine), true);
    } else {
      if (reply.open !== isOpen()) {
        shift(reply.open);
        return;
      }
      const ids = new Set(reply.requests.map((request) => request.id));
      for (const id of [...rows.keys()]) if (!ids.has(id) && !approving.has(id)) dropRow(id);
      for (const request of reply.requests)
        if (!rows.has(request.id)) {
          const row = requestRow(request);
          rows.set(request.id, row);
          empty.remove();
          requestRows.append(row);
        }
      drawEmpty();
    }
    timer = setTimeout(() => void poll(at), POLL_MS);
  };

  /** Sends `request`, the button pressed held until it is answered, and shifts to `open` when it is done. */
  const switching = (button: HTMLButtonElement, request: PairingRequest, open: boolean) => {
    button.disabled = true;
    const at = generation;
    void asking(ask, request).then((reply) => {
      if (at !== generation) return;
      button.disabled = false;
      if (reply instanceof Error || reply.op !== "done") {
        told(pairingProblem(reply, machine), true);
        return;
      }
      told("", false);
      shift(open);
    });
  };

  const drawPair = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!isOpen()) {
      rows.clear();
      approving.clear();
      requestRows.replaceChildren();
      const allow: HTMLButtonElement = action("link", "Allow pairing", () =>
        switching(allow, { op: "open", seconds: OPEN_SECONDS }, true),
      );
      pairGroup.replaceChildren(
        settingGroup(
          "Pair a device",
          settingRow(
            {
              label: "Allow pairing",
              hint: "Accept pairing requests for the next ten minutes.",
              said: pairSaid,
            },
            allow,
          ),
        ),
      );
      timer = setTimeout(() => void poll(generation), POLL_MS);
      return;
    }
    drawEmpty();
    const stop: HTMLButtonElement = action("x", "Stop", () =>
      switching(stop, { op: "close" }, false),
    );
    pairGroup.replaceChildren(
      settingGroup(
        "Pair a device",
        settingRow(
          {
            label: "Waiting for requests",
            hint: `On the other device, add ${machine} by its address; type here the code it shows.`,
            said: pairSaid,
          },
          stop,
        ),
        requestRows,
      ),
    );
    void poll(generation);
  };

  void asking(ask, { op: "peers" }).then((reply) => {
    if (reply instanceof Error || reply.op !== "peers") {
      body.replaceChildren(settingsNote(pairingProblem(reply, machine)));
      return;
    }
    drawPair();
    body.replaceChildren(pairGroup, peersGroup);
    refreshPeers = keepDrawn<PairingReply | Error>(reply, POLL_MS, {
      read: () => asking(ask, { op: "peers" }),
      tells: peersTell,
      draw: drawPeers,
      shown: () => body.isConnected,
    });
  });
  return body;
}
