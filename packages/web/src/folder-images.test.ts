import { describe, expect, it } from "vitest";
import { folderImages, type ImageFiles } from "./folder-images.ts";
import type { ByteChannel } from "./opened.ts";

/** Where the machine ends the stream. */
const END = Symbol("end");

class FakeStream implements ByteChannel {
  readonly sent: unknown[] = [];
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
    return new Promise((resolve) => {
      this.#ended = () => resolve(undefined);
    });
  }

  finish(): void {}

  close(): void {
    this.closed = true;
    this.#ended?.();
  }
}

/** The machine as the streams it is asked on, each kind answered in turn. */
class Machine {
  readonly opened: FakeStream[] = [];
  readonly #answers = new Map<string, FakeStream[]>();

  answer(name: string, stream: FakeStream): FakeStream {
    this.#answers.set(name, [...(this.#answers.get(name) ?? []), stream]);
    return stream;
  }

  readonly open = (name: string): ByteChannel => {
    const stream = this.#answers.get(name)?.shift();
    if (!stream) throw new Error(`no ${name} stream was expected`);
    this.opened.push(stream);
    return stream;
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const folder = (machine: Machine) =>
  machine.answer("file", new FakeStream({ op: "opened_folder", ticket: "t1", path: "/w" }));
const image = (text: string) => [
  { op: "part", mime_type: "image/png", start: 0, size: text.length, total: text.length },
  bytes(text),
  END,
];

/** The files told next, once an image arrived or failed to. */
function told(): { arrived: (files: ImageFiles) => void; next: () => Promise<ImageFiles> } {
  const waiting: Array<(files: ImageFiles) => void> = [];
  return {
    arrived: (files) => waiting.shift()?.(files),
    next: () => new Promise((resolve) => waiting.push(resolve)),
  };
}

describe("folderImages", () => {
  it("reads an image named within the folder through the folder's ticket and tells when it arrived", async () => {
    const machine = new Machine();
    const opening = folder(machine);
    const blob = machine.answer("blob", new FakeStream(...image("light")));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    expect(images.files.stat("/w/assets/light.png")).toBeFalsy();
    const files = await next();

    expect(opening.sent).toEqual([{ op: "open_folder", path: "/w", temp: true }]);
    expect(blob.sent).toEqual([
      expect.objectContaining({ op: "read", ticket: "t1", path: "/w/assets/light.png", start: 0 }),
    ]);
    expect(files).not.toBe(images.files);
    expect(files.stat("/w/assets/light.png")).toEqual({ path: "/w/assets/light.png", len: 5 });
    expect(new TextDecoder().decode(files.read("/w/assets/light.png", 100) ?? undefined)).toBe(
      "light",
    );
    expect(files.read("/w/assets/light.png", 4)).toBeFalsy();
  });

  it("leaves it to the machine to refuse an image outside the folders the ticket reads", async () => {
    const machine = new Machine();
    folder(machine);
    machine.answer("blob", new FakeStream(...image("shot")));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    images.files.stat("/private/tmp/scratchpad/shot.png");
    const files = await next();

    expect(files.stat("/private/tmp/scratchpad/shot.png")).toEqual({
      path: "/private/tmp/scratchpad/shot.png",
      len: 4,
    });
  });

  it("asks for nothing but images", () => {
    const machine = new Machine();
    const images = folderImages(machine.open, "/w", () => {});

    expect(images.files.stat("/w/notes.md")).toBeFalsy();
    expect(images.files.stat("/w/.env")).toBeFalsy();
    expect(machine.opened).toEqual([]);
  });

  it("asks once for an image the machine refuses, and opens the folder once for every image", async () => {
    const machine = new Machine();
    folder(machine);
    machine.answer("blob", new FakeStream({ op: "refused", reason: "not within the folder" }));
    machine.answer("blob", new FakeStream(...image("dark")));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    images.files.stat("/w/link.png");
    let files = await next();
    images.files.stat("/w/dark.png");
    files = await next();

    expect(files.stat("/w/link.png")).toBeFalsy();
    expect(files.stat("/w/dark.png")).toEqual({ path: "/w/dark.png", len: 4 });
    expect(machine.opened.map((stream) => stream.sent[0])).toEqual([
      { op: "open_folder", path: "/w", temp: true },
      expect.objectContaining({ path: "/w/link.png" }),
      expect.objectContaining({ path: "/w/dark.png" }),
    ]);
    expect(files.unread("/w/link.png")).toEqual({ why: "failed", reason: "not within the folder" });
  });

  it("leaves out an image larger than it shows, and says how large it is", async () => {
    const machine = new Machine();
    folder(machine);
    const blob = machine.answer(
      "blob",
      new FakeStream({ op: "part", mime_type: "image/png", start: 0, size: 4, total: 9 }, END),
    );
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived, 4);

    images.files.stat("/w/large.png");
    const files = await next();

    expect(blob.sent).toEqual([expect.objectContaining({ start: 0, end: 5 })]);
    expect(files.stat("/w/large.png")).toBeFalsy();
    expect(files.unread("/w/large.png")).toEqual({ why: "large", size: 9, max: 4 });
  });

  it("tells an image the machine has no file for from one outside the folders it reads", async () => {
    const machine = new Machine();
    folder(machine);
    machine.answer(
      "blob",
      new FakeStream({ op: "refused", reason: "/w/gone.png could not be read", kind: "missing" }),
    );
    machine.answer(
      "blob",
      new FakeStream({
        op: "refused",
        reason: "/etc/x.png is not within the folder opened",
        kind: "outside",
      }),
    );
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    images.files.stat("/w/gone.png");
    await next();
    images.files.stat("/etc/x.png");
    const files = await next();

    expect(files.unread("/w/gone.png")).toEqual({ why: "missing" });
    expect(files.unread("/etc/x.png")).toEqual({ why: "outside" });
  });

  it("says an image is being read until it was, and has nothing to say of one read or never asked for", async () => {
    const machine = new Machine();
    folder(machine);
    machine.answer("blob", new FakeStream(...image("light")));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    images.files.stat("/w/light.png");
    expect(images.files.unread("/w/light.png")).toEqual({ why: "reading" });
    const files = await next();

    expect(files.unread("/w/light.png")).toBeNull();
    expect(files.unread("/w/other.png")).toBeNull();
  });

  it("says of an image whose folder the machine would not open what the machine said", async () => {
    const machine = new Machine();
    machine.answer("file", new FakeStream({ op: "refused", reason: "/w is not a folder" }));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);

    images.files.stat("/w/a.png");
    const files = await next();

    expect(files.unread("/w/a.png")).toEqual({ why: "failed", reason: "/w is not a folder" });
  });

  it("gives up the folder's ticket when closed", async () => {
    const machine = new Machine();
    const opening = folder(machine);
    machine.answer("blob", new FakeStream(...image("x")));
    const { arrived, next } = told();
    const images = folderImages(machine.open, "/w", arrived);
    images.files.stat("/w/x.png");
    await next();

    images.close();

    expect(opening.closed).toBe(true);
  });
});
