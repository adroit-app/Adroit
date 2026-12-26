import { describe, expect, it } from "vitest";
import { attachTerminal, type TerminalChannel, type TerminalWorker } from "./attach.ts";
import type { Update } from "./model.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const update: Update = {
  ready: true,
  rows: 24,
  cols: 80,
  lines: [],
  cursor: null,
  title: null,
  cwd: null,
  background: "#000000",
  mouse: false,
  viewport: { offset: 0, max: 24 },
};

function fixture() {
  const incoming: ReturnType<typeof deferred<Uint8Array | undefined>>[] = [];
  const fed: number[][] = [];
  const encoded: string[] = [];
  const sent: number[][] = [];
  let closed = 0;
  let finished = 0;
  const channel: TerminalChannel = {
    recv() {
      const next = deferred<Uint8Array | undefined>();
      incoming.push(next);
      return next.promise;
    },
    async send(bytes) {
      sent.push([...bytes]);
    },
    close() {
      closed++;
      for (const next of incoming) next.resolve(undefined);
    },
  };
  const themed: string[] = [];
  const worker: TerminalWorker = {
    async start(_rows, _cols, _cellSize, palette) {
      if (palette) themed.push(palette.background);
    },
    async theme(palette) {
      themed.push(palette.background);
      return { update: { ...update, background: palette.background }, ms: 0 };
    },
    async feed(bytes) {
      fed.push([...bytes]);
      return { update, ms: 0 };
    },
    async input(json) {
      encoded.push(json);
      return new Uint8Array([encoded.length]);
    },
    async scroll() {
      return new Uint8Array([0]);
    },
    async finish() {
      finished++;
    },
    close() {},
  };
  return {
    channel,
    worker,
    themed,
    incoming,
    fed,
    encoded,
    sent,
    get closed() {
      return closed;
    },
    get finished() {
      return finished;
    },
  };
}
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("a live terminal byte stream", () => {
  it("goes on reading while a piece is taken in, and takes what arrived meanwhile in one piece", async () => {
    const f = fixture();
    const busy = deferred<void>();
    f.worker.feed = async (bytes) => {
      f.fed.push([...bytes]);
      if (f.fed.length === 1) await busy.promise;
      return { update: { ...update, title: String(f.fed.length) }, ms: 0 };
    };
    const shown: (string | null)[] = [];
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      update: (next) => shown.push(next.title),
    });
    for (const [at, bytes] of [[1, 2], [3], [4, 5], [6]].entries()) {
      await tick();
      f.incoming[at]?.resolve(new Uint8Array(bytes));
    }
    await tick();
    expect(f.fed).toEqual([[1, 2]]);
    expect(shown).toEqual([]);
    busy.resolve();
    await tick();
    expect(f.fed).toEqual([
      [1, 2],
      [3, 4, 5, 6],
    ]);
    expect(shown).toEqual(["1", "2"]);
    expect(f.sent).toEqual([]);
    view.close();
    await view.done;
    expect(f.closed).toBe(1);
  });
  it("stops reading while more waits to be taken in than it may hold", async () => {
    const f = fixture();
    const busy = deferred<void>();
    f.worker.feed = async (bytes) => {
      f.fed.push([...bytes]);
      if (f.fed.length === 1) await busy.promise;
      return { update, ms: 0 };
    };
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      maxUnread: 3,
      update() {},
    });
    for (const [at, bytes] of [[1], [2, 3], [4, 5]].entries()) {
      await tick();
      f.incoming[at]?.resolve(new Uint8Array(bytes));
    }
    await tick();
    expect(f.incoming).toHaveLength(3);
    busy.resolve();
    await tick();
    expect(f.fed).toEqual([[1], [2, 3, 4, 5]]);
    expect(f.incoming).toHaveLength(4);
    view.close();
    await view.done;
  });
  it("takes in all that arrived before the terminal ended", async () => {
    const f = fixture();
    const busy = deferred<void>();
    const order: string[] = [];
    f.worker.feed = async (bytes) => {
      order.push(`feed ${bytes}`);
      if (order.length === 1) await busy.promise;
      return { update, ms: 0 };
    };
    f.worker.finish = async () => {
      order.push("finish");
    };
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      update: () => order.push("update"),
    });
    await tick();
    f.incoming[0]?.resolve(new Uint8Array([1]));
    await tick();
    f.incoming[1]?.resolve(new Uint8Array([2]));
    await tick();
    f.incoming[2]?.resolve(undefined);
    await tick();
    busy.resolve();
    expect(await view.done).toBeUndefined();
    expect(order).toEqual(["feed 1", "update", "feed 2", "update", "finish"]);
  });
  it("takes in all that arrived before the stream failed, then tells why", async () => {
    const f = fixture();
    const busy = deferred<void>();
    const order: string[] = [];
    f.worker.feed = async (bytes) => {
      order.push(`feed ${bytes}`);
      if (order.length === 1) await busy.promise;
      return { update, ms: 0 };
    };
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      update: () => order.push("update"),
    });
    await tick();
    f.incoming[0]?.resolve(new Uint8Array([1]));
    await tick();
    f.incoming[1]?.resolve(new Uint8Array([2]));
    await tick();
    f.incoming[2]?.reject(new Error("the link was lost"));
    await tick();
    busy.resolve();
    expect(await view.done).toBe("the link was lost");
    expect(order).toEqual(["feed 1", "update", "feed 2", "update"]);
    expect(f.finished).toBe(0);
    expect(f.closed).toBe(1);
  });
  it("keeps key input ordered while an earlier send is blocked", async () => {
    const f = fixture();
    const blocked = deferred<void>();
    let sends = 0;
    f.channel.send = async (bytes) => {
      f.sent.push([...bytes]);
      if (++sends === 1) await blocked.promise;
    };
    const view = attachTerminal(f.channel, f.worker, { rows: 24, cols: 80, update() {} });
    const first = view.input({ type: "key_bytes", bytes: "YQ==" });
    const second = view.input({ type: "key_bytes", bytes: "Yg==" });
    await tick();
    expect(f.sent).toEqual([[1]]);
    blocked.resolve();
    await Promise.all([first, second]);
    expect(f.sent).toEqual([[1], [2]]);
    expect(f.encoded.map((json) => JSON.parse(json).bytes)).toEqual(["YQ==", "Yg=="]);
    view.close();
    await view.done;
  });
  it("counts relative scroll steps in input order without blocking arriving output", async () => {
    const f = fixture();
    const blocked = deferred<void>();
    let sends = 0;
    f.channel.send = async (bytes) => {
      f.sent.push([...bytes]);
      if (++sends === 1) await blocked.promise;
    };
    const scrolled: number[] = [];
    f.worker.scroll = async (rows) => {
      scrolled.push(rows);
      return new Uint8Array([10 + scrolled.length]);
    };
    const view = attachTerminal(f.channel, f.worker, { rows: 24, cols: 80, update() {} });
    const first = view.input({ type: "key_bytes", bytes: "YQ==" });
    const step1 = view.scroll(3);
    const step2 = view.scroll(3);
    const last = view.input({ type: "key_bytes", bytes: "Yg==" });
    await tick();
    f.incoming[0]?.resolve(new Uint8Array([9]));
    await tick();
    expect(f.fed).toEqual([[9]]);
    expect(f.sent).toEqual([[1]]);
    blocked.resolve();
    await Promise.all([first, step1, step2, last]);
    expect(scrolled).toEqual([3, 3]);
    expect(f.sent).toEqual([[1], [11], [12], [2]]);
    view.close();
    await view.done;
  });
  it("charges pending viewport steps to the same bounded input budget", async () => {
    const f = fixture();
    const blocked = deferred<void>();
    f.channel.send = () => blocked.promise;
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      maxPending: 17,
      update() {},
    });
    const first = view.scroll(3);
    await expect(view.scroll(3)).rejects.toThrow("queue");
    blocked.resolve();
    await first.catch(() => {});
    expect(await view.done).toContain("queue");
  });
  it("rejects non-native viewport step values without damaging the attachment", async () => {
    const f = fixture();
    const view = attachTerminal(f.channel, f.worker, { rows: 24, cols: 80, update() {} });
    for (const rows of [NaN, Infinity, 0.5, 2147483648, -2147483649])
      await expect(view.scroll(rows)).rejects.toThrow("32-bit");
    await view.scroll(1);
    expect(f.sent).toEqual([[0]]);
    view.close();
    expect(await view.done).toBeUndefined();
  });
  it("checks the final frame boundary and reports a truncated attachment", async () => {
    const f = fixture();
    f.worker.finish = async () => {
      throw new Error("partial felis frame");
    };
    const view = attachTerminal(f.channel, f.worker, { rows: 24, cols: 80, update() {} });
    await tick();
    f.incoming[0]?.resolve(undefined);
    expect(await view.done).toBe("partial felis frame");
    expect(f.closed).toBe(1);
  });
  it("refuses a full input queue visibly rather than dropping a key", async () => {
    const f = fixture();
    const blocked = deferred<void>();
    f.channel.send = () => blocked.promise;
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      maxPending: 80,
      update() {},
    });
    const first = view.input({ type: "key_bytes", bytes: "x".repeat(40) });
    const rejected = expect(
      view.input({ type: "key_bytes", bytes: "y".repeat(40) }),
    ).rejects.toThrow("queue");
    await rejected;
    blocked.resolve();
    await first.catch(() => {});
    expect(await view.done).toContain("queue");
    expect(f.closed).toBe(1);
  });
});

describe("a terminal's theme", () => {
  const palette = {
    palette: Array.from({ length: 16 }, () => "#000000"),
    foreground: "#202020",
    background: "#fafafa",
  };

  it("starts in the theme given, and draws the screen again in one given later", async () => {
    const f = fixture();
    const drawn: string[] = [];
    const view = attachTerminal(f.channel, f.worker, {
      rows: 24,
      cols: 80,
      palette,
      update(next) {
        drawn.push(next.background);
      },
    });
    await tick();
    expect(f.themed).toEqual(["#fafafa"]);
    await view.theme({ ...palette, background: "#101010" });
    expect(f.themed).toEqual(["#fafafa", "#101010"]);
    expect(drawn).toEqual(["#101010"]);
    view.close();
    await view.done;
  });
});
