import { describe, expect, it } from "vitest";
import { type BlobChannel, linkBlobs } from "./blobs.ts";

/** A `blob` stream whose machine's side the test plays. */
class FakeStream implements BlobChannel {
  readonly sent: Uint8Array[] = [];
  finished = false;
  closed = false;
  readonly #incoming: Array<Uint8Array | undefined> = [];

  constructor(...replies: Array<unknown | Uint8Array | undefined>) {
    for (const reply of replies) {
      this.#incoming.push(
        reply === undefined || reply instanceof Uint8Array
          ? reply
          : new TextEncoder().encode(JSON.stringify(reply)),
      );
    }
  }

  async send(message: Uint8Array): Promise<void> {
    this.sent.push(message);
  }

  async recv(): Promise<Uint8Array | undefined> {
    return this.#incoming.shift();
  }

  finish(): void {
    this.finished = true;
  }

  close(): void {
    this.closed = true;
  }

  request(): unknown {
    return JSON.parse(new TextDecoder().decode(this.sent[0]));
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("a session's images on the link", () => {
  it("are stored by asking, then sending the bytes in pieces and ending", async () => {
    const stream = new FakeStream({ op: "stored", name: "ab.png", uri: "file:///s/ab.png" });
    const blobs = linkBlobs(() => stream, "s1", 4);

    const stored = await blobs.put("image/png", bytes("0123456789"));

    expect(stored).toEqual({ name: "ab.png", uri: "file:///s/ab.png" });
    expect(stream.request()).toEqual({
      op: "put",
      session: "s1",
      mime_type: "image/png",
      size: 10,
    });
    expect(stream.sent.slice(1).map((piece) => new TextDecoder().decode(piece))).toEqual([
      "0123",
      "4567",
      "89",
    ]);
    expect(stream.finished).toBe(true);
    expect(stream.closed).toBe(true);
  });

  it("are read back whole, however many pieces they come in", async () => {
    const stream = new FakeStream(
      { op: "found", mime_type: "image/png", size: 6 },
      bytes("abc"),
      bytes("def"),
      undefined,
    );
    const blobs = linkBlobs(() => stream, "s1");

    const image = await blobs.get("ab.png");

    expect(stream.request()).toEqual({ op: "get", session: "s1", name: "ab.png" });
    expect(image.mimeType).toBe("image/png");
    expect(new TextDecoder().decode(image.bytes)).toBe("abcdef");
  });

  it("fail with the machine's reason when it refuses", async () => {
    const blobs = linkBlobs(() => new FakeStream({ op: "refused", reason: "no session" }), "s1");

    await expect(blobs.put("image/png", bytes("a"))).rejects.toThrow("no session");
    await expect(blobs.get("ab.png")).rejects.toThrow("no session");
  });

  it("fail when fewer bytes come back than the machine said", async () => {
    const stream = new FakeStream(
      { op: "found", mime_type: "image/png", size: 6 },
      bytes("abc"),
      undefined,
    );

    await expect(linkBlobs(() => stream, "s1").get("ab.png")).rejects.toThrow();
  });
});

describe("a link to one of a session's images", () => {
  it("names the image when it lies in the session's own folder, and nothing else", () => {
    const blobs = linkBlobs(() => new FakeStream(), "s1");

    expect(blobs.nameOf("file:///state/sessions/s1.blobs/ab.png")).toBe("ab.png");
    for (const uri of [
      "file:///state/sessions/s2.blobs/ab.png",
      "file:///work/ab.png",
      "https://example.com/s1.blobs/ab.png",
      "file:///state/sessions/s1.blobs/",
    ]) {
      expect(blobs.nameOf(uri), uri).toBeUndefined();
    }
  });
});
