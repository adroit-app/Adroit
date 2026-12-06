// A session's images over the link's `blob` stream
// (crates/protocol/src/blob.rs).

import type { Blobs } from "./session.ts";

/** A `blob` stream; a link's `Stream` is one. */
export interface BlobChannel {
  send(message: Uint8Array): Promise<void>;
  /** The next message, or `undefined` once the machine ended the stream. */
  recv(): Promise<Uint8Array | undefined>;
  /** Ends this side of the stream. */
  finish(): void;
  close(): void;
}

type Reply =
  | { op: "stored"; name: string; uri: string }
  | { op: "found"; mime_type: string; size: number }
  | { op: "refused"; reason: string };

/** The most bytes the machine takes in one message of an image (`BLOB_PIECE`). */
const PIECE = 1 << 20;

/** The images of `session`, each reached on a `blob` stream `open` opens. */
export function linkBlobs(open: () => BlobChannel, session: string, piece = PIECE): Blobs {
  const asking = async <T>(request: unknown, asked: (stream: BlobChannel) => Promise<T>) => {
    const stream = open();
    try {
      await stream.send(new TextEncoder().encode(JSON.stringify(request)));
      return await asked(stream);
    } finally {
      stream.close();
    }
  };
  // The machine keeps a session's images in a folder named for it alone.
  const marker = `/${session}.blobs/`;
  return {
    nameOf: (uri) => {
      const at = uri.lastIndexOf(marker);
      const name = at < 0 ? "" : uri.slice(at + marker.length);
      return uri.startsWith("file://") && name !== "" && !name.includes("/") ? name : undefined;
    },
    put: (mimeType, bytes) =>
      asking({ op: "put", session, mime_type: mimeType, size: bytes.length }, async (stream) => {
        for (let at = 0; at < bytes.length; at += piece) {
          await stream.send(bytes.subarray(at, at + piece));
        }
        stream.finish();
        const reply = await answer(stream);
        if (reply.op !== "stored") throw refusal(reply);
        return { name: reply.name, uri: reply.uri };
      }),
    get: (name) =>
      asking({ op: "get", session, name }, async (stream) => {
        stream.finish();
        const reply = await answer(stream);
        if (reply.op !== "found") throw refusal(reply);
        const bytes = new Uint8Array(reply.size);
        let at = 0;
        for (;;) {
          const message = await stream.recv();
          if (message === undefined) break;
          if (at + message.length > bytes.length)
            throw new Error("more of the image came than said");
          bytes.set(message, at);
          at += message.length;
        }
        if (at !== bytes.length) throw new Error(`${at} of the image's ${bytes.length} bytes came`);
        return { mimeType: reply.mime_type, bytes };
      }),
  };
}

async function answer(stream: BlobChannel): Promise<Reply> {
  const message = await stream.recv();
  if (message === undefined) throw new Error("the blob stream ended with no answer");
  return JSON.parse(new TextDecoder().decode(message)) as Reply;
}

function refusal(reply: Reply): Error {
  return new Error(reply.op === "refused" ? reply.reason : `unexpected answer ${reply.op}`);
}
