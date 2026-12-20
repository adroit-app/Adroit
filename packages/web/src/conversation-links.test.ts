import { type ChatState, type Entry, initialState, type ToolEntry } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { conversationLinks, reachedAt } from "./conversation-links.ts";

const text = (text: string) => ({ type: "text" as const, text });
const user = (id: string, said: string, time?: number): Entry => ({
  kind: "user",
  id,
  content: [text(said)],
  ...(time === undefined ? {} : { at: { time, agent: true } }),
});
const agent = (id: string, said: string): Entry => ({ kind: "agent", id, content: [text(said)] });
const tool = (over: Partial<ToolEntry>): ToolEntry => ({
  kind: "tool",
  id: "tool",
  title: "Tool",
  name: null,
  toolKind: "execute",
  status: "completed",
  content: [],
  locations: [],
  rawInput: null,
  rawOutput: null,
  ...over,
});
const read = (entries: Entry[], over: Partial<ChatState> = {}) =>
  conversationLinks({ ...initialState("main"), entries, ...over });
const urls = (said: string) => read([agent("a", said)]).map((one) => one.url);

describe("finding the links of a conversation", () => {
  it.each([
    ["https://example.com/aを見てください", "https://example.com/a"],
    ["**https://example.com/a**", "https://example.com/a"],
    ["「https://example.com/a」。", "https://example.com/a"],
    ["see https://example.com/a, then", "https://example.com/a"],
    ["(https://example.com/b)", "https://example.com/b"],
    ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
    ["[Foo](https://en.wikipedia.org/wiki/Foo_(bar))", "https://en.wikipedia.org/wiki/Foo_(bar)"],
    ["www.example.com/a", "https://www.example.com/a"],
    ["<https://example.com/a?b=c&d=e>", "https://example.com/a?b=c&d=e"],
    ["acme/app#53", "https://github.com/acme/app/issues/53"],
  ])("reads %s", (said, url) => {
    expect(urls(said)).toEqual([url]);
  });
  it.each(["https://", "http://$HOST/a", "https://foo", "src/a#b", "a thought"])(
    "takes %s for no link",
    (said) => {
      expect(urls(said)).toEqual([]);
    },
  );
  it.each([
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://example.com/a"/></svg>',
    "<svg xmlns:xlink='http://www.w3.org/1999/xlink'/> https://example.com/a",
    String.raw`{"icon": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"} https://example.com/a`,
  ])("takes the namespace in %s for no link", (said) => {
    expect(urls(said)).toEqual(["https://example.com/a"]);
  });
  it("keeps a path in Japanese that Markdown holds", () => {
    expect(read([agent("a", "[猫](https://ja.wikipedia.org/wiki/ネコ)")])).toMatchObject([
      { title: "猫", where: "ja.wikipedia.org/wiki/ネコ" },
    ]);
  });
});

describe("a link to what the machine serves", () => {
  it.each([
    ["https://localhost:8443/app?q=1#top", "https://studio.local:8443/app?q=1#top"],
    ["http://127.0.0.1:3000/", "http://studio.local:3000/"],
    ["https://localhost/", "https://studio.local/"],
  ])("changes only the host of %s", (url, reached) => {
    expect(reachedAt(url, "http://studio.local:1")).toBe(reached);
  });
});

describe("what a link says it is", () => {
  it("is called as the conversation calls it, wherever it was called so", () => {
    expect(
      read([
        user("u", "https://example.com/auth/refresh"),
        agent("a", "I read [仕様：トークンの更新](https://example.com/auth/refresh)."),
      ]),
    ).toMatchObject([{ title: "仕様：トークンの更新", where: "example.com/auth/refresh" }]);
  });
  it("is called by its place when the conversation names it only `here` or by its address", () => {
    expect(
      read([
        agent("a", "[here](https://example.com/a/) [https://example.com/a](https://example.com/a)"),
      ]),
    ).toMatchObject([{ title: "example.com/a", where: null }]);
  });
  it("tells pull requests and issues by their repository and number", () => {
    const links = read([
      agent("a", "https://github.com/acme/app/pull/128/files and acme/app#97"),
      agent("b", "[Refresh a token](https://github.com/acme/app/pull/128#discussion_r1)"),
    ]);
    expect(links).toMatchObject([
      {
        kind: "pull",
        title: "Refresh a token",
        where: "acme/app #128",
        url: "https://github.com/acme/app/pull/128",
        times: 2,
      },
      { kind: "issue", title: "acme/app #97", where: null },
    ]);
  });
  it("sets apart what is served on this machine", () => {
    expect(read([agent("a", "Open http://localhost:5173/ now")])).toMatchObject([
      { kind: "local", title: "localhost:5173", where: null },
    ]);
  });
});

describe("who a link is from", () => {
  it("is from the user once the user gave it, and counts each message that has it", () => {
    expect(
      read([
        user("u1", "https://example.com/a https://example.com/a/", 1000),
        agent("a1", "https://example.com/a"),
        user("u2", "https://example.com/a again", 5000),
        agent("a2", "https://example.com/b"),
      ]),
    ).toMatchObject([
      { url: "https://example.com/b", from: "agent", times: 1, entry: "a2", at: 5000 },
      { url: "https://example.com/a", from: "you", times: 3, entry: "u2", at: 5000 },
    ]);
  });
  it("is made by the agent when a command of its opened it, and is called by the title given", () => {
    const made = tool({
      rawInput: { command: 'gh pr create --title "Refresh an expired token" --body-file b.md' },
      rawOutput: "Creating pull request\nhttps://github.com/acme/app/pull/128\n",
      times: { startedAt: 1000, endedAt: 3000, agent: true },
    });
    expect(read([made])).toMatchObject([
      { from: "made", title: "Refresh an expired token", where: "acme/app #128", at: 3000 },
    ]);
  });
  it("takes the page a tool fetched, and leaves out what else tools print", () => {
    expect(
      read([
        tool({ id: "f", toolKind: "fetch", rawInput: { url: "https://example.com/doc" } }),
        tool({ id: "c", rawInput: { command: "cat x" }, rawOutput: "https://example.com/noise" }),
      ]).map((one) => one.url),
    ).toEqual(["https://example.com/doc"]);
  });
  it("finds the address a shell left running serves at", () => {
    const entries: Entry[] = [tool({ content: [{ type: "terminal", terminalId: "dev" }] })];
    const dev = {
      id: "dev",
      command: "bun run dev",
      output:
        "\u001b[32m➜\u001b[39m Local: \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m",
      exitStatus: null,
    };
    expect(
      read(entries, {
        terminals: { dev, once: { ...dev, id: "once", output: "http://localhost:9" } },
        background: [{ type: "terminal", terminalId: "dev" }],
      }),
    ).toMatchObject([{ kind: "local", title: "localhost:5173", where: "bun run dev" }]);
  });
});
