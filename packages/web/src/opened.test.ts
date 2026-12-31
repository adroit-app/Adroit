import { describe, expect, it } from "vitest";

import {
  type ByteChannel,
  dataUrl,
  decodeText,
  drawnText,
  MEDIA_SHOWN,
  openFile,
  ReadRefused,
  readPart,
  shownAs,
} from "./opened.ts";

/** Where the machine ends the stream. */
const END = Symbol("end");

/** A stream whose replies are given up front, recording what is sent. */
class FakeStream implements ByteChannel {
  readonly sent: unknown[] = [];
  finished = false;
  closed = false;
  readonly #replies: Array<Uint8Array | undefined>;
  #ended: (() => void) | undefined;

  constructor(...replies: Array<unknown>) {
    this.#replies = replies.map((reply) =>
      reply === END
        ? undefined
        : reply instanceof Uint8Array
          ? reply
          : new TextEncoder().encode(JSON.stringify(reply)),
    );
  }

  async sendJson(message: unknown): Promise<void> {
    this.sent.push(message);
  }

  async recvJson<Message>(): Promise<Message | undefined> {
    const reply = await this.recv();
    return reply === undefined
      ? undefined
      : (JSON.parse(new TextDecoder().decode(reply)) as Message);
  }

  recv(): Promise<Uint8Array | undefined> {
    if (this.#replies.length > 0) return Promise.resolve(this.#replies.shift());
    // Nothing more until the stream is given up, as the machine holds a
    // ticket's stream open.
    return new Promise((resolve) => {
      this.#ended = () => resolve(undefined);
    });
  }

  finish(): void {
    this.finished = true;
  }

  close(): void {
    this.closed = true;
    this.#ended?.();
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);

it("draws Markdown, HTML and SVG from their text, and nothing else", () => {
  const drawn = ["text/markdown", "text/html", "image/svg+xml"];
  const others = ["text/plain", "image/png", "application/pdf", "application/octet-stream"];
  expect([...drawn, ...others].filter((type) => drawnText(shownAs(type, 10)))).toEqual(drawn);
});

describe("openFile", () => {
  it("opens the file on a file stream and reads it through the ticket on blob streams", async () => {
    const file = new FakeStream({
      op: "opened",
      ticket: "t1",
      name: "a.txt",
      mime_type: "text/plain",
      size: 5,
    });
    const blob = new FakeStream(
      { op: "part", mime_type: "text/plain", start: 1, size: 3, total: 5 },
      bytes("bc"),
      bytes("d"),
      END,
    );
    const opened = new Map([
      ["file", file],
      ["blob", blob],
    ]);

    const open = await openFile((name) => opened.get(name) as FakeStream, "/w/a.txt");
    expect(file.sent).toEqual([{ op: "open", path: "/w/a.txt" }]);
    expect([open.name, open.mimeType, open.size]).toEqual(["a.txt", "text/plain", 5]);

    const part = await open.read(1, 4);
    expect(blob.sent).toEqual([{ op: "read", ticket: "t1", start: 1, end: 4 }]);
    expect(blob.finished).toBe(true);
    expect(new TextDecoder().decode(part)).toBe("bcd");

    expect(file.closed).toBe(false);
    open.close();
    expect(file.closed).toBe(true);
  });

  it("is refused with the machine's reason", async () => {
    const file = new FakeStream({ op: "refused", reason: "/w/x is not a file" });
    await expect(openFile(() => file, "/w/x")).rejects.toThrow("/w/x is not a file");
    expect(file.closed).toBe(true);
  });

  it("a read refused, or cut short, fails", async () => {
    const file = new FakeStream({
      op: "opened",
      ticket: "t1",
      name: "a",
      mime_type: "text/plain",
      size: 5,
    });
    const refused = new FakeStream({ op: "refused", reason: "closed" }, END);
    const short = new FakeStream(
      { op: "part", mime_type: "text/plain", start: 0, size: 5, total: 5 },
      bytes("ab"),
      END,
    );
    const blobs = [refused, short];
    const open = await openFile(
      (name) => (name === "file" ? file : (blobs.shift() as FakeStream)),
      "/a",
    );
    await expect(open.read(0, 5)).rejects.toThrow("closed");
    await expect(open.read(0, 5)).rejects.toThrow("2 of 5 bytes");
  });

  it("a part larger than asked, as a file grown since it was opened gives, is refused before it is read", async () => {
    const file = new FakeStream({
      op: "opened",
      ticket: "t1",
      name: "a",
      mime_type: "video/mp4",
      size: 5,
    });
    const grown = new FakeStream(
      { op: "part", mime_type: "video/mp4", start: 0, size: 1 << 30, total: 1 << 30 },
      END,
    );
    const open = await openFile((name) => (name === "file" ? file : grown), "/a");
    await expect(open.read(0, 5)).rejects.toThrow("another part");
    expect(grown.closed).toBe(true);
  });

  it("closing ends a read under way", async () => {
    const file = new FakeStream({
      op: "opened",
      ticket: "t1",
      name: "a",
      mime_type: "text/plain",
      size: 5,
    });
    const slow = new FakeStream({
      op: "part",
      mime_type: "text/plain",
      start: 0,
      size: 5,
      total: 5,
    });
    const open = await openFile((name) => (name === "file" ? file : slow), "/a");
    const reading = open.read(0, 5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    open.close();
    await expect(reading).rejects.toThrow();
    expect([file.closed, slow.closed]).toEqual([true, true]);
  });

  it("aborted while it opens, gives the file stream up at once", async () => {
    const file = new FakeStream();
    const aborting = new AbortController();
    const opening = openFile(() => file, "/a", aborting.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    aborting.abort();
    await expect(opening).rejects.toThrow("closed");
    expect(file.closed).toBe(true);
  });
});

describe("dataUrl", () => {
  it("carries the bytes and their type", () => {
    expect(dataUrl("image/svg+xml", bytes("<svg/>"))).toBe(
      `data:image/svg+xml;base64,${btoa("<svg/>")}`,
    );
  });
});

describe("shownAs", () => {
  it("shows each type as the page can draw it", () => {
    expect(shownAs("image/png", 10)).toBe("image");
    expect(shownAs("image/svg+xml", 10)).toBe("svg");
    expect(shownAs("video/mp4", 10)).toBe("video");
    expect(shownAs("audio/mpeg", 10)).toBe("audio");
    expect(shownAs("application/pdf", 10)).toBe("pdf");
    expect(shownAs("text/html", 10)).toBe("html");
    expect(shownAs("text/markdown", 10)).toBe("markdown");
    expect(shownAs("text/plain", 10)).toBe("text");
    expect(shownAs("application/octet-stream", 10)).toBe("none");
  });

  it("shows no whole file past the bound, but text from its start", () => {
    expect(shownAs("video/mp4", MEDIA_SHOWN + 1)).toBe("none");
    expect(shownAs("text/plain", MEDIA_SHOWN + 1)).toBe("text");
    expect(shownAs("text/markdown", MEDIA_SHOWN + 1)).toBe("markdown");
  });
});

describe("readPart", () => {
  it("fails a refused read with the machine's reason and the kind of refusal, when it said one", async () => {
    const asked = { ticket: "t1", path: "/w/a.png", start: 0, end: 5 };
    const missing = new FakeStream({
      op: "refused",
      reason: "/w/a.png could not be read",
      kind: "missing",
    });
    const refused = await readPart(missing, asked).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ReadRefused);
    expect(refused).toMatchObject({ message: "/w/a.png could not be read", kind: "missing" });

    const closed = new FakeStream({ op: "refused", reason: "nothing is open under this ticket" });
    await expect(readPart(closed, asked)).rejects.toMatchObject({
      message: "nothing is open under this ticket",
      kind: null,
    });

    const ended = new FakeStream(END);
    const silent = await readPart(ended, asked).catch((error: unknown) => error);
    expect(silent).not.toBeInstanceOf(ReadRefused);
    expect(silent).toMatchObject({ message: "the blob stream ended with no answer" });
  });
});

describe("decodeText", () => {
  it("decodes UTF-8, keeping a character cut at the end of a part out", () => {
    const text = new TextEncoder().encode("日本語");
    expect(decodeText(text)).toBe("日本語");
    expect(decodeText(text.subarray(0, 7))).toBe("日本");
  });

  it("finds no text in what is not UTF-8", () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x00, 0x80]))).toBeUndefined();
    expect(decodeText(new Uint8Array([0x61, 0x00, 0x62]))).toBeUndefined();
  });
});
