// A file opened to be shown: its ticket is held on a `file` stream
// (crates/protocol/src/file.rs) while it is open, and its contents are read
// through the ticket on `blob` streams (crates/protocol/src/blob.rs).

/** A stream of the link, carrying JSON and bytes; a link's `Stream` is one. */
export interface ByteChannel {
  sendJson(message: unknown): Promise<void>;
  recvJson<Message>(): Promise<Message | undefined>;
  recv(): Promise<Uint8Array | undefined>;
  /** Ends this side of the stream. */
  finish(): void;
  close(): void;
}

type FileReply =
  | { op: "opened"; ticket: string; name: string; mime_type: string; size: number }
  | { op: "refused"; reason: string };

type BlobReply =
  | { op: "part"; mime_type: string; start: number; size: number; total: number }
  | { op: "refused"; reason: string; kind?: RefusalKind };

/**
 * What a client can act on in the machine's refusal to read a file within a
 * folder: nothing lies at the path, or it leads out of the folders read.
 */
export type RefusalKind = "missing" | "outside";

/** A read the machine refused, in its words, and of what kind when it said. */
export class ReadRefused extends Error {
  readonly kind: RefusalKind | null;

  constructor(reason: string, kind: RefusalKind | null = null) {
    super(reason);
    this.name = "ReadRefused";
    this.kind = kind;
  }
}

export interface OpenFile {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  /** The bytes from `start` up to `end`; fewer when the file ends sooner. */
  read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>;
  /** Closes the file: its ticket reads nothing more, and reads under way end. */
  close(): void;
}

/**
 * Opens the file `path` on the streams `open` opens by name. Aborting
 * `signal` closes it, whether it is still opening or open.
 */
export async function openFile(
  open: (name: string) => ByteChannel,
  path: string,
  signal?: AbortSignal,
): Promise<OpenFile> {
  const streams = new Set<ByteChannel>();
  const opening = (name: string) => {
    const stream = open(name);
    streams.add(stream);
    return stream;
  };
  const close = () => {
    for (const stream of streams) stream.close();
    streams.clear();
  };
  if (signal?.aborted) throw new Error("the file was closed");
  signal?.addEventListener("abort", close, { once: true });
  const held = opening("file");
  let reply: FileReply | undefined;
  try {
    await held.sendJson({ op: "open", path });
    reply = await held.recvJson<FileReply>();
    if (signal?.aborted) throw new Error("the file was closed");
    if (reply?.op !== "opened")
      throw new Error(reply?.reason ?? "the file stream ended with no answer");
  } catch (error) {
    close();
    throw error;
  }
  const { ticket } = reply;
  return {
    name: reply.name,
    mimeType: reply.mime_type,
    size: reply.size,
    async read(start, end) {
      const stream = opening("blob");
      try {
        const { bytes } = await readPart(stream, { ticket, start, end });
        if (bytes === undefined) throw new Error("the file was not read");
        return bytes;
      } finally {
        stream.close();
        streams.delete(stream);
      }
    },
    close,
  };
}

/** What a `blob` stream reads through a ticket: its file, or a file within its folder at `path`. */
export interface PartAsked {
  ticket: string;
  path?: string;
  start: number;
  end: number;
}

/**
 * The part `asked` names, read on `stream`; its bytes are left unread when
 * `wanted` turns the part down by its size.
 */
export async function readPart(
  stream: ByteChannel,
  asked: PartAsked,
  wanted: (total: number) => boolean = () => true,
): Promise<{ total: number; bytes: Uint8Array<ArrayBuffer> | undefined }> {
  await stream.sendJson({ op: "read", ...asked });
  stream.finish();
  const part = await stream.recvJson<BlobReply>();
  if (part === undefined) throw new Error("the blob stream ended with no answer");
  if (part.op !== "part") throw new ReadRefused(part.reason, part.kind ?? null);
  if (part.start !== asked.start || part.size > asked.end - asked.start)
    throw new Error("the machine sent another part of the file than asked");
  if (!wanted(part.total)) return { total: part.total, bytes: undefined };
  const bytes = new Uint8Array(part.size);
  let at = 0;
  for (;;) {
    const piece = await stream.recv();
    if (piece === undefined) break;
    if (at + piece.length > bytes.length) throw new Error("more of the file came than said");
    bytes.set(piece, at);
    at += piece.length;
  }
  if (at !== bytes.length) throw new Error(`${at} of ${bytes.length} bytes of the file came`);
  return { total: part.total, bytes };
}

/**
 * How a file is drawn: whole, as text from its start, or not at all. SVG is
 * drawn apart from other images: a script in it must find no origin of the
 * page's, even opened in a tab of its own.
 */
export type ShownAs =
  "image" | "svg" | "video" | "audio" | "pdf" | "html" | "markdown" | "text" | "none";

/** Whether what is drawn is made from text, which can be edited as well. */
export function drawnText(as: ShownAs): boolean {
  return as === "markdown" || as === "html" || as === "svg";
}

/** The most bytes of a file drawn whole: images, media, PDF and HTML are read entire. */
export const MEDIA_SHOWN = 64 << 20;

/** The most bytes of a text file read to be shown. */
export const TEXT_SHOWN = 1 << 20;

/** The most bytes of a text file that can be edited, as MAX_TEXT of crates/protocol/src/file.rs. */
export const TEXT_EDITED = 4 << 20;

export function shownAs(mimeType: string, size: number): ShownAs {
  if (mimeType === "text/markdown") return "markdown";
  if (mimeType.startsWith("text/") && mimeType !== "text/html") return "text";
  if (size > MEDIA_SHOWN) return "none";
  if (mimeType === "image/svg+xml") return "svg";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "text/html") return "html";
  return "none";
}

/**
 * `bytes` as UTF-8 text, a character cut at their end left out; none when
 * they are not text.
 */
export function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return undefined;
  }
}

/** `bytes` of the type `mimeType` as a `data:` URL, which carries no origin. */
export function dataUrl(mimeType: string, bytes: Uint8Array): string {
  let binary = "";
  // In pieces: a call takes only so many arguments.
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return `data:${mimeType};base64,${btoa(binary)}`;
}
