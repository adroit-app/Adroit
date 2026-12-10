// The machine's own correspondence records, independent of ACP conversations.

export interface Party {
  code: string;
  session: string;
  name: string | null;
  cwd: string;
}

export interface Message {
  sequence: number;
  id: string;
  sender: Party;
  recipient: Party;
  body: string;
  at: number;
  delivery:
    | { state: "pending" }
    | { state: "sending"; host: string; at: number }
    | { state: "accepted"; host: string; at: number; native_message: string | null }
    | { state: "failed"; host: string; at: number; reason: string }
    | { state: "uncertain"; host: string; at: number };
}

export interface Page {
  messages: Message[];
  next: number | null;
}

type Reply = ({ op: "messages" } & Page) | { op: "refused"; reason: string };

interface Channel {
  sendJson(request: unknown): Promise<void>;
  finish(): void;
  recv(): Promise<Uint8Array | undefined>;
  close(): void;
}

/** A page can exceed one Link message; its newline ends the JSON reply. */
export async function readCorrespondence(
  stream: Channel,
  session: string,
  after = 0,
): Promise<Page> {
  try {
    await stream.sendJson({ op: "list", session, after });
    stream.finish();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const bytes = await stream.recv();
      if (bytes === undefined) throw new Error("The correspondence stream ended before its reply.");
      text += decoder.decode(bytes, { stream: true });
      if (!text.endsWith("\n")) continue;
      const reply = JSON.parse(text) as Reply;
      if (reply.op === "refused") throw new Error(reply.reason);
      return { messages: reply.messages, next: reply.next };
    }
  } finally {
    stream.close();
  }
}
