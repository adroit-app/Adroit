// The machine's Accept connections page: allowing devices to pair with it,
// approving each with the code it shows, and forgetting those paired, as
// Adroit's Accept connections page does. Only the machine's own user may ask
// this of it, so the page works only in the app on that machine.

import { element } from "./dom.ts";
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
}

export type PairingRequest =
  | { op: "open"; seconds: number }
  | { op: "close" }
  | { op: "waiting" }
  | { op: "approve"; id: number; code: string }
  | { op: "reject"; id: number }
  | { op: "peers" }
  | { op: "forget"; client: string };

export type PairingReply =
  | { op: "done" }
  | { op: "waiting"; requests: Waiting[] }
  | { op: "paired"; client: string }
  | { op: "peers"; peers: Peer[] }
  | { op: "refused"; reason: string };

export type AskPairing = (request: PairingRequest) => Promise<PairingReply>;

/** How long pairing stays open once allowed. */
const OPEN_SECONDS = 10 * 60;
/** How often the waiting requests are read while pairing is open. */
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
  return `Only ${machine}'s own user pairs devices with it: open these settings in the app on ${machine}, or run adroit-next pair there.`;
}

async function asking(ask: AskPairing, request: PairingRequest): Promise<PairingReply | Error> {
  try {
    return await ask(request);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

// Until when each machine was last allowed to pair, so that a page shown again
// finds it open: the machine does not say, and pairing is left to close by
// itself rather than when a page goes, which a closed window cannot tell. A
// request that comes meanwhile still pairs only with the code its device shows.
const openUntils = new Map<string, number>();

const short = (client: string) => (client.length > 16 ? `${client.slice(0, 16)}…` : client);

export function pairingPage(machine: string, ask: AskPairing): HTMLElement {
  const body = element("div", { className: "settings-general" }, settingsNote("Reading…"));
  const pairGroup = element("div");
  const peersGroup = element("div");
  const pairSaid = saidLine();

  let openUntil = openUntils.get(machine) ?? 0;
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

  const isOpen = () => Date.now() < openUntil;
  const told = (text: string, wrong: boolean) => {
    pairSaid.classList.toggle("wrong", wrong);
    pairSaid.textContent = text;
  };
  const shift = (open: boolean) => {
    generation += 1;
    openUntil = open ? Date.now() + OPEN_SECONDS * 1000 : 0;
    openUntils.set(machine, openUntil);
    drawPair();
  };
  const dropRow = (id: number) => {
    rows.get(id)?.remove();
    rows.delete(id);
    drawEmpty();
  };

  const drawPeers = async (read?: PairingReply) => {
    const reply = read ?? (await asking(ask, { op: "peers" }));
    if (reply instanceof Error || reply.op !== "peers") {
      peersGroup.replaceChildren(settingsNote(pairingProblem(reply, machine)));
      return;
    }
    peersGroup.replaceChildren(
      settingGroup(
        "Paired devices",
        ...(reply.peers.length === 0
          ? [settingRow({ label: "None yet" })]
          : reply.peers.map((peer) => {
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
                  void drawPeers();
                });
              });
              forget.title = `Forget ${peer.name}; it must pair again to link`;
              return settingRow(
                { label: peer.name, hint: `Key ${short(peer.client)}`, said: forgetSaid },
                forget,
              );
            })),
      ),
    );
  };

  const requestRow = (request: Waiting): HTMLElement => {
    const rowSaid = saidLine();
    const code = element("input", {
      type: "text",
      className: "settings-text settings-mono settings-code",
      placeholder: "Code",
      spellcheck: false,
      autocomplete: "off",
      autocapitalize: "off",
      inputMode: "numeric",
      ariaLabel: `Code shown on ${request.name}`,
    });
    const controls = () => [code, pair, refuse];
    const pair = action("check", "Pair", () => {
      if (approving.has(request.id)) return;
      approving.add(request.id);
      for (const one of controls()) one.disabled = true;
      const at = generation;
      void asking(ask, { op: "approve", id: request.id, code: code.value }).then((reply) => {
        approving.delete(request.id);
        const paired = !(reply instanceof Error) && reply.op === "paired";
        if (paired) void drawPeers();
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
    code.addEventListener("keydown", (event) => {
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
    // A page shown before this one may still have opened or closed it since.
    const shared = openUntils.get(machine) ?? 0;
    if (shared !== openUntil) {
      generation += 1;
      openUntil = shared;
      drawPair();
      return;
    }
    if (!isOpen()) {
      shift(false);
      return;
    }
    const reply = await asking(ask, { op: "waiting" });
    if (at !== generation || !body.isConnected) return;
    if (reply instanceof Error || reply.op !== "waiting") {
      told(pairingProblem(reply, machine), true);
    } else {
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
    void drawPeers(reply);
  });
  return body;
}
