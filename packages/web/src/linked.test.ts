import { describe, expect, it } from "vitest";
import { type Closable, keepLinked } from "./linked.ts";

/** A link that closes when the test says so. */
class FakeLink implements Closable {
  #close: (reason: string) => void = () => {};
  readonly #closed = new Promise<string>((resolve) => {
    this.#close = resolve;
  });

  closed(): Promise<string> {
    return this.#closed;
  }

  drop(reason: string): void {
    this.#close(reason);
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("keeping linked", () => {
  it("links again once the link closes, and hands on each link", async () => {
    const links = [new FakeLink(), new FakeLink()];
    const linked: FakeLink[] = [];
    const lost: string[] = [];

    void keepLinked<FakeLink>({
      connect: async (): Promise<FakeLink> => links.shift() ?? new Promise<FakeLink>(() => {}),
      linked: (link) => linked.push(link),
      lost: (reason) => lost.push(reason),
      wait: async () => {},
    });
    await settle();
    linked[0]?.drop("the server restarted");
    await settle();

    expect(linked).toHaveLength(2);
    expect(lost).toEqual(["the server restarted"]);
  });

  it("links no more once it is over", async () => {
    const link = new FakeLink();
    let over = false;
    let tries = 0;
    const kept = keepLinked<FakeLink>({
      connect: async () => {
        tries += 1;
        return link;
      },
      linked: () => {},
      lost: () => {},
      wait: async () => {},
      over: () => over,
    });
    await settle();

    over = true;
    link.drop("removed");
    await kept;

    expect(tries).toBe(1);
  });

  it("tries again, waiting longer each time up to a bound, until it links", async () => {
    let tries = 0;
    const waits: number[] = [];
    const linked: FakeLink[] = [];

    void keepLinked<FakeLink>({
      connect: async () => {
        tries += 1;
        if (tries < 6) throw new Error("refused");
        return new FakeLink();
      },
      linked: (link) => linked.push(link),
      lost: () => {},
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    while (linked.length === 0) await settle();

    expect(waits).toEqual([500, 1000, 2000, 4000, 5000]);
  });
});

describe("a machine that cannot be reached", () => {
  it("is told why each try failed, so the window can say so meanwhile", async () => {
    let tries = 0;
    const failed: string[] = [];
    const linked: FakeLink[] = [];
    void keepLinked<FakeLink>({
      connect: async () => {
        tries += 1;
        if (tries < 3) throw new Error(`refused ${tries}`);
        return new FakeLink();
      },
      linked: (link) => linked.push(link),
      lost: () => {},
      failed: (reason) => failed.push(reason),
      wait: async () => {},
    });
    while (linked.length === 0) await settle();
    expect(failed).toEqual(["refused 1", "refused 2"]);
  });
});
