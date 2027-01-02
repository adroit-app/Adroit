import { Stream } from "@adroit/link";
import { expect, test, vi } from "vitest";
import type { Asked, Headers, Told } from "./channel.ts";
import { type Asker, type Landing, landingOf, Site, type Wanted } from "./site.ts";

interface Request {
  port: number;
  method: string;
  target: string;
  headers: Headers;
  body?: boolean;
}
type Reply = {
  status?: number;
  headers?: Headers;
  body?: string | string[];
  /** Whether nothing follows the body, not even its end. */
  stalls?: boolean;
};

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (given: Uint8Array) => new TextDecoder().decode(given);

/** A machine whose ports answer as `answers` says, and what it was asked. */
function machine(answers: (request: Request) => Reply) {
  const asked: (Request & { sent: string })[] = [];
  let open = 0;
  let most = 0;
  const site = new Site(() => ({
    open(name) {
      expect(name).toBe("site");
      open++;
      most = Math.max(most, open);
      let request: (Request & { sent: string }) | undefined;
      let replies: Uint8Array[] | undefined;
      let over = false;
      let stalls = false;
      let free = () => {};
      const freed = new Promise<undefined>((resolve) => {
        free = () => resolve(undefined);
      });
      return new Stream({
        async send(message) {
          if (!request) {
            request = { ...JSON.parse(text(message)), sent: "" };
            if (request) asked.push(request);
          } else request.sent += text(message);
        },
        async recv() {
          await Promise.resolve();
          if (!request) throw new Error("nothing was asked");
          if (!replies) {
            const { status = 200, headers = [], body = "", ...more } = answers(request);
            stalls = more.stalls === true;
            replies = [
              bytes(JSON.stringify({ status, headers })),
              ...[body].flat().filter(Boolean).map(bytes),
            ];
          }
          const reply = replies.shift();
          return reply ?? (stalls ? freed : undefined);
        },
        finish() {},
        reset() {},
        free() {
          if (!over) open--;
          over = true;
          free();
        },
      });
    },
  }));
  return { site, asked, most: () => most, open: () => open };
}

const wanted = (url: string, more: Partial<Wanted> = {}): Wanted => ({
  method: "GET",
  url,
  headers: [],
  reach: "page",
  from: url,
  ...more,
});
async function read({ body }: { body: AsyncIterable<Uint8Array> }): Promise<string> {
  let whole = "";
  for await (const piece of body) whole += text(piece);
  return whole;
}
const sent = (request: { headers: Headers } | undefined, name: string) =>
  request?.headers.find(([one]) => one === name)?.[1];

test("the site is asked as if by a browser on its own machine", async () => {
  const { site, asked } = machine(() => ({ body: "ok" }));
  const answer = await site.ask(
    wanted("http://localhost:3000/a?b=1#c", {
      method: "POST",
      reach: "script",
      headers: [
        ["Origin", "https://frames.example"],
        ["Referer", "https://frames.example/"],
        ["content-type", "text/plain"],
      ],
      body: bytes("posted").buffer,
    }),
  );
  expect(await read(answer)).toBe("ok");
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ port: 3000, method: "POST", target: "/a?b=1", sent: "posted" });
  expect(sent(asked[0], "host")).toBe("localhost:3000");
  expect(sent(asked[0], "origin")).toBe("http://localhost:3000");
  expect(sent(asked[0], "content-type")).toBe("text/plain");
  expect(JSON.stringify(asked)).not.toContain("frames.example");
});

test("a cookie the site sets is sent back to it and never shown in an answer", async () => {
  const { site, asked } = machine(() => ({ headers: [["set-cookie", "a=1; Path=/; HttpOnly"]] }));
  const answer = await site.ask(wanted("http://localhost:3000/"));
  await read(answer);
  await read(await site.ask(wanted("http://localhost:3000/b")));
  expect(answer.headers.some(([name]) => name === "set-cookie")).toBe(false);
  expect(sent(asked[1], "cookie")).toBe("a=1");
});

test("a page is redirected by going on, so that its address is the one it ends at", async () => {
  const { site, asked } = machine(() => ({ status: 302, headers: [["location", "/home"]] }));
  const answer = await site.ask(wanted("http://localhost:3000/", { method: "POST" }));
  expect(answer.status).toBe(200);
  expect(await read(answer)).toContain('href="/home"');
  expect(asked).toHaveLength(1);
});

test("pages that lead on to one another without end are given up", async () => {
  const { site } = machine(() => ({ status: 302, headers: [["location", "/"]] }));
  const led = async () => (await site.ask(wanted("http://localhost:3000/"))).status;
  for (let one = 0; one < 100; one++) expect(await led()).toBe(200);
  expect(await led()).toBe(502);
  expect(await led()).toBe(200);
});

test("an HTML file to save is given as the site made it", async () => {
  const body = '<script src="http://localhost:4000/a.js"></script>';
  const { site } = machine(() => ({
    headers: [
      ["content-type", "text/html"],
      ["content-disposition", "attachment"],
    ],
    body,
  }));
  expect(await read(await site.ask(wanted("http://localhost:3000/")))).toBe(body);
});

test("an answer that cannot be unpacked is let go of, though the site does not end it", async () => {
  const { site, open } = machine(() => ({
    headers: [["content-encoding", "gzip"]],
    body: "not packed",
    stalls: true,
  }));
  const answer = await site.ask(wanted("http://localhost:3000/", { reach: "script" }));
  await expect(read(answer)).rejects.toThrow();
  await vi.waitFor(() => expect(open()).toBe(0));
});

test("a script's request follows a redirect as a GET, or as it was where the site says so", async () => {
  for (const [status, method, body] of [
    [303, "GET", ""],
    [307, "POST", "x"],
  ] as const) {
    const { site, asked } = machine(({ target }) =>
      target === "/" ? { status, headers: [["location", "/to"]] } : { body: "there" },
    );
    const url = "http://localhost:3000/";
    const answer = await site.ask(
      wanted(url, { method: "POST", reach: "script", body: bytes("x").buffer }),
    );
    expect(await read(answer)).toBe("there");
    expect(asked[1]).toMatchObject({ method, target: "/to", sent: body });
  }
});

test("a site leads nowhere but to the machine's own loopback", async () => {
  const { site, asked } = machine(() => ({
    status: 302,
    headers: [["location", "http://192.168.0.1/"]],
  }));
  await expect(site.ask(wanted("http://localhost:3000/", { reach: "script" }))).rejects.toThrow(
    "192.168.0.1",
  );
  expect(asked).toHaveLength(1);
});

test("another port's answer is kept from a page's scripts unless it shares it", async () => {
  const from = "http://localhost:3000/";
  const shared = machine(() => ({
    headers: [["access-control-allow-origin", "http://localhost:3000"]],
    body: "given",
  }));
  const other = wanted("http://localhost:4000/", { from, reach: "script" });
  expect(await read(await shared.site.ask(other))).toBe("given");
  const held = machine(() => ({ body: "secret" }));
  await expect(held.site.ask(other)).rejects.toThrow("does not share");
  expect(held.open()).toBe(0);
});

test("another port is asked first about a request a form could not make, and not made it when it refuses", async () => {
  const from = "http://localhost:3000/";
  const { site, asked } = machine(() => ({
    headers: [["access-control-allow-origin", "http://localhost:3000"]],
  }));
  await expect(
    site.ask(wanted("http://localhost:4000/", { from, method: "DELETE", reach: "script" })),
  ).rejects.toThrow("does not allow");
  expect(asked.map(({ method }) => method)).toEqual(["OPTIONS"]);
});

test("only so many requests are made at once, and each gets its turn", async () => {
  const { site, most, open } = machine(({ target }) => ({ body: target }));
  const answers = await Promise.all(
    Array.from({ length: 50 }, async (_, one) =>
      read(await site.ask(wanted(`http://localhost:3000/${one}`, { reach: "script" }))),
    ),
  );
  expect(answers).toEqual(Array.from({ length: 50 }, (_, one) => `/${one}`));
  expect(most()).toBeLessThanOrEqual(16);
  expect(open()).toBe(0);
});

test("a page that cannot be had is told why, which a script's request fails with", async () => {
  const { site } = machine(() => {
    throw new Error("nothing listens on port 3000");
  });
  const url = "http://localhost:3000/";
  const answer = await site.ask(wanted(url));
  expect(answer.status).toBe(502);
  expect(await read(answer)).toContain("nothing listens on port 3000");
  await expect(site.ask(wanted(url, { reach: "script" }))).rejects.toThrow("nothing listens");
});

test("what a page loads from another port is found however its HTML is cut", async () => {
  const text = `<p>1 < 2</p>${" ".repeat(2000)}<script src="http://localhost:4000/a.js"></script><p>é`;
  const { site } = machine(() => ({ headers: [["content-type", "text/html"]], body: [...text] }));
  const given = await read(await site.ask(wanted("http://localhost:3000/")));
  expect(given).toContain('<script src="/.adroit/at/localhost:4000/a.js"></script><p>é');
});

const AT = "http://localhost:3000/app/page";
/** A document at `AT` that says what it likes over its port. */
function document(site: Site, asker: Partial<Asker> = {}) {
  const { port1, port2 } = new MessageChannel();
  const heard: Asked[] = [];
  const told: Told[] = [];
  const close = site.serve(port2, {
    known: (url) => url,
    from: AT,
    scripts: false,
    hears: (asked) => heard.push(asked),
    lands: () => {},
    ...asker,
  });
  port1.onmessage = ({ data }) => told.push(data);
  const say = (asked: Asked) => port1.postMessage(asked);
  const asks = (url: string, more: Partial<Extract<Asked, { kind: "request" }>> = {}) =>
    say({ kind: "request", id: 1, method: "GET", url, headers: [], reach: "script", ...more });
  const answered = () =>
    vi.waitFor(() => {
      const last = told.findLast(({ kind }) => ["end", "failed", "kept"].includes(kind));
      if (!last) throw new Error("no answer yet");
      return last;
    });
  return { port: port1, say, asks, answered, heard, told, close };
}

test("a document says it is at its own port alone, whatever it says", async () => {
  const { say, heard } = document(new Site(() => undefined));
  for (const url of ["javascript:alert(1)", "https://bank.example/", "http://localhost:4000/"])
    say({ kind: "at", url, loading: true, how: "loads" });
  const own = { kind: "at", url: `${AT}#part`, loading: false, how: "steps" } as const;
  say(own);
  await vi.waitFor(() => expect(heard).toEqual([own]));
});

test.each([
  ["a page", { reach: "page" }, "text/plain"],
  ["an element that is given text", { reach: "element" }, "application/json"],
  ["an element that deletes", { reach: "element", method: "DELETE" }, "image/png"],
] as const)(
  "another port's answer is kept from scripts that say they are %s",
  async (_, more, type) => {
    const { site, asked } = machine(() => ({ headers: [["content-type", type]], body: "secret" }));
    const { asks, answered } = document(site);
    asks("http://localhost:4000/", more);
    expect(await answered()).toMatchObject({ kind: "failed" });
    expect(asked.map(({ method }) => method)).not.toContain("DELETE");
  },
);

test("what a page puts in a request beside its own fields gives it nothing", async () => {
  const { site } = machine(() => ({ body: "secret" }));
  const { port, answered } = document(site);
  const request = { kind: "request", id: 1, method: "GET", headers: [], reach: "script" };
  port.postMessage({
    ...request,
    url: "http://localhost:4000/",
    machine: "m",
    from: "http://localhost:4000/",
  });
  expect(await answered()).toMatchObject({ kind: "failed" });
});

test("a title that is no text, and an address of no page, are not the tab's", async () => {
  const { port, say, heard } = document(new Site(() => undefined));
  port.postMessage({ kind: "titled", title: 1 });
  say({ kind: "at", url: "blob:http://localhost:3000/a", loading: false, how: "loads" });
  say({ kind: "titled", title: "A" });
  await vi.waitFor(() => expect(heard).toEqual([{ kind: "titled", title: "A" }]));
});

test("a redirect to a path of two slashes stays at its port", async () => {
  const { site } = machine(() => ({
    status: 302,
    headers: [["location", "http://localhost:3000//foo/bar"]],
  }));
  const text = await read(await site.ask(wanted("http://localhost:3000/")));
  const [, led = ""] = /href="([^"]*)"/.exec(text) ?? [];
  expect(new URL(led, "https://frames.example/").href).toBe("https://frames.example//foo/bar");
});

test.each([
  [200, [["content-type", "text/html; charset=utf-8"]], "told"],
  [200, [["content-type", "application/json"]], "untold"],
  [200, [], "untold"],
  [
    200,
    [
      ["content-type", "text/html"],
      ["content-disposition", "attachment; filename=a.html"],
    ],
    "stays",
  ],
  [204, [], "stays"],
] as [number, Headers, Landing][])("an answer of %i with %j is %s", (status, headers, landing) => {
  expect(landingOf({ status, headers })).toBe(landing);
});

test("an element shows another port's picture, unless scripts alone ask there", async () => {
  const picture = () => ({ headers: [["content-type", "image/png"]] as Headers, body: "drawn" });
  for (const [scripts, kind] of [
    [false, "end"],
    [true, "failed"],
  ] as const) {
    const { asks, answered } = document(machine(picture).site, { scripts });
    asks("http://localhost:4000/a.png", { reach: "element" });
    expect(await answered()).toMatchObject({ kind });
  }
});

test("a script sees the cookies of its document's folder, and what became of the one it set", async () => {
  const { site } = machine(() => ({ headers: [["set-cookie", "kept=1; Path=/app; HttpOnly"]] }));
  await read(await site.ask(wanted(AT)));
  await read(await site.ask(wanted("http://localhost:3000/app/b")));
  const { say, answered } = document(site);
  say({ kind: "cookie", set: "here=1" });
  expect(await answered()).toEqual({ kind: "kept", value: "here=1" });
  say({ kind: "cookie", set: "kept=mine; path=/app" });
  await vi.waitFor(async () => expect(await answered()).toEqual({ kind: "kept", value: "here=1" }));
});

/** A machine that answers and then sends nothing more, and how many it holds open. */
function endless() {
  let open = 0;
  const site = new Site(() => ({
    open() {
      open++;
      let given = false;
      let over = false;
      let end = () => {};
      const ended = new Promise<undefined>((resolve) => {
        end = () => resolve(undefined);
      });
      const free = () => {
        if (!over) open--;
        over = true;
        end();
      };
      return new Stream({
        async send() {},
        async recv() {
          if (given) return ended;
          given = true;
          return bytes(JSON.stringify({ status: 200, headers: [] }));
        },
        finish() {},
        reset() {
          if (over) throw new Error("null pointer passed to rust");
          end();
        },
        free,
      });
    },
  }));
  return { site, open: () => open };
}

test("what a document left open is closed once it is gone", async () => {
  const { site, open } = endless();
  const { asks, say, heard, close } = document(site);
  asks(AT, { headers: [["accept", "text/event-stream"]] });
  for (let again = 0; again < 3; again++)
    say({ kind: "socket", id: 2, url: "ws://localhost:3000/", protocols: [] });
  await vi.waitFor(() => expect(open()).toBe(2));
  say({ kind: "gone" });
  await vi.waitFor(() => expect(open()).toBe(0));
  expect(heard).toEqual([{ kind: "gone" }]);
  expect(close).not.toThrow();
});

test("connections that stay open leave room for a page's requests, and for the window", async () => {
  const { site, open } = endless();
  const { asks, say } = document(site);
  for (let id = 10; id < 100; id++)
    say({ kind: "socket", id, url: "ws://localhost:3000/", protocols: [] });
  await vi.waitFor(() => expect(open()).toBeGreaterThan(0));
  const held = open();
  expect(held).toBeLessThan(48);
  asks(AT);
  await vi.waitFor(() => expect(open()).toBe(held + 1));
});
