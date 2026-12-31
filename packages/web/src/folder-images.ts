// The images a Markdown document drawn from a folder names, read from the
// machine through a ticket for that folder and the machine's temporary
// folders, where agents keep what they make to show
// (crates/files/src/tickets.rs); the machine refuses any other. The
// renderer asks for files as it draws and cannot wait, so an image is read
// the first time it is named and the document drawn again once it arrives.

import type { FileStat, Files } from "@arto-app/markdown/wasm";

import { type ByteChannel, ReadRefused, readPart } from "./opened.ts";

/** The most bytes of one image drawn within a document. */
export const IMAGE_SHOWN = 16 << 20;

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i;

/**
 * Why an image was not read, for the document to say in the image's place:
 * the machine has no file at its path, the path lies outside the folders
 * read, it is still being read, the file holds more bytes than are drawn,
 * or the machine refused it in words of its own.
 */
export type ImageUnread =
  | { why: "missing" | "outside" | "reading" }
  | { why: "large"; size: number; max: number }
  | { why: "failed"; reason: string };

/** The files a document is drawn with, which also say why one was not read. */
export interface HostFiles extends Files {
  /** Why the image at `path`, as `stat` was asked for it, was not read; null once it was, or when it was never asked for. */
  unread(path: string): ImageUnread | null;
}

export interface FolderImages {
  /** The images read so far; each that arrives brings a new one to `arrived`. */
  readonly files: HostFiles;
  /** Gives up the folder's ticket and the reads under way. */
  close(): void;
}

type FolderReply =
  { op: "opened_folder"; ticket: string; path: string } | { op: "refused"; reason: string };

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
  arrived: (files: HostFiles) => void,
  max = IMAGE_SHOWN,
): FolderImages {
  /** Each image asked for: its bytes, why it was not read, or null while it is read. */
  const read = new Map<string, Uint8Array | ImageUnread | null>();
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
    let got: Uint8Array | ImageUnread;
    try {
      const asked = { ticket: await opened(), path, start: 0, end: max + 1 };
      if (closed) return;
      const stream = opening("blob");
      try {
        const { total, bytes } = await readPart(stream, asked, (total) => total <= max);
        got = bytes ?? { why: "large", size: total, max };
      } finally {
        stream.close();
        streams.delete(stream);
      }
    } catch (error) {
      console.debug("An image of the Markdown could not be read", path, error);
      got =
        error instanceof ReadRefused && error.kind !== null
          ? { why: error.kind }
          : { why: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
    read.set(path, got);
    tell();
  };
  const bytesOf = (path: string) => {
    const got = read.get(path);
    return got instanceof Uint8Array ? got : null;
  };
  const snapshot = (): HostFiles => ({
    stat(path): FileStat | null {
      if (!IMAGE.test(path)) return null;
      if (!read.has(path) && !closed) {
        read.set(path, null);
        void fetch(path);
      }
      const bytes = bytesOf(path);
      return bytes ? { path, len: bytes.length } : null;
    },
    read(path, limit) {
      const bytes = bytesOf(path);
      return bytes && bytes.length <= limit ? bytes : null;
    },
    unread(path) {
      const got = read.get(path);
      if (got === null) return { why: "reading" };
      return got instanceof Uint8Array || got === undefined ? null : got;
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
