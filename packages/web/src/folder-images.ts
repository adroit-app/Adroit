// The images a Markdown document drawn from a folder names, read from the
// machine through a ticket for that folder and the machine's temporary
// folders, where agents keep what they make to show
// (crates/files/src/tickets.rs); the machine refuses any other. The
// renderer asks for files as it draws and cannot wait, so an image is read
// the first time it is named and the document drawn again once it arrives.

import type { FileStat, Files } from "@arto-app/markdown/wasm";

import { type ByteChannel, readPart } from "./opened.ts";

/** The most bytes of one image drawn within a document. */
export const IMAGE_SHOWN = 16 << 20;

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i;

export interface FolderImages {
  /** The images read so far; each that arrives brings a new one to `arrived`. */
  readonly files: Files;
  /** Gives up the folder's ticket and the reads under way. */
  close(): void;
}

type FolderReply =
  | { op: "opened_folder"; ticket: string; path: string }
  | { op: "refused"; reason: string };

/**
 * The images within `folder`, or the temporary folders, on the machine
 * whose streams `open` opens,
 * read as the renderer names them. `arrived` is given the files anew each
 * time images arrive or turn out unreadable, for the document to be drawn
 * again with them.
 */
export function folderImages(
  open: (name: string) => ByteChannel,
  folder: string,
  arrived: (files: Files) => void,
  max = IMAGE_SHOWN,
): FolderImages {
  const read = new Map<string, Uint8Array | null>();
  const streams = new Set<ByteChannel>();
  let closed = false;
  let ticket: Promise<string> | undefined;
  let telling = false;

  const opening = (name: string) => {
    const stream = open(name);
    streams.add(stream);
    return stream;
  };
  const opened = () => {
    ticket ??= (async () => {
      const stream = opening("file");
      await stream.sendJson({ op: "open_folder", path: folder, temp: true });
      const reply = await stream.recvJson<FolderReply>();
      if (reply?.op !== "opened_folder")
        throw new Error(reply?.reason ?? "the file stream ended with no answer");
      return reply.ticket;
    })();
    return ticket;
  };
  const tell = () => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      if (!closed) arrived(snapshot());
    });
  };
  const fetch = async (path: string) => {
    let bytes: Uint8Array | undefined;
    try {
      const asked = { ticket: await opened(), path, start: 0, end: max + 1 };
      if (closed) return;
      const stream = opening("blob");
      try {
        ({ bytes } = await readPart(stream, asked, (total) => total <= max));
      } finally {
        stream.close();
        streams.delete(stream);
      }
    } catch (error) {
      console.debug("An image of the Markdown could not be read", path, error);
    }
    read.set(path, bytes ?? null);
    tell();
  };
  const snapshot = (): Files => ({
    stat(path): FileStat | null {
      if (!IMAGE.test(path)) return null;
      const bytes = read.get(path);
      if (bytes === undefined && !closed) {
        read.set(path, null);
        void fetch(path);
      }
      return bytes ? { path, len: bytes.length } : null;
    },
    read(path, limit) {
      const bytes = read.get(path);
      return bytes && bytes.length <= limit ? bytes : null;
    },
  });

  return {
    files: snapshot(),
    close() {
      closed = true;
      for (const stream of streams) stream.close();
      streams.clear();
    },
  };
}
