import type { CompletionItem, TextReferences } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { offerSessionLinks, sessionProvider } from "./session-mentions.ts";
import type { Session } from "./sessions.ts";

function session(code: string, title: string, more: Partial<Session> = {}): Session {
  return {
    id: `id-${code}`,
    code,
    title,
    cwd: "/work/app",
    workspace: "/work/app",
    worktree: "/work/app",
    agent: "claude",
    started: 0,
    running: true,
    waiting: false,
    ...more,
  };
}

async function completed(sessions: Session[], query: string, own?: string) {
  const items = await sessionProvider(
    () => sessions,
    () => own,
  ).complete(query, { signal: new AbortController().signal });
  return (items as CompletionItem[]).map((item) => item.insertText);
}

describe("the machine's sessions offered after #", () => {
  const fix = session("k2m4", "Fix the login", { started: 1 });
  const docs = session("p7q9", "Write the docs", { started: 2, cwd: "/work/site" });

  it("writes the code, listed by the session's name and where it works", async () => {
    const provider = sessionProvider(
      () => [fix],
      () => undefined,
    );

    expect(provider.trigger).toBe("#");
    expect(await provider.complete("", { signal: new AbortController().signal })).toEqual([
      { label: "Fix the login", insertText: "#k2m4", detail: "k2m4 · app", kind: "session" },
    ]);
  });

  it("finds a session by its code, its name or its folder", async () => {
    expect(await completed([fix, docs], "k2")).toEqual(["#k2m4"]);
    expect(await completed([fix, docs], "DOCS")).toEqual(["#p7q9"]);
    expect(await completed([fix, docs], "site")).toEqual(["#p7q9"]);
    expect(await completed([fix, docs], "nothing")).toEqual([]);
  });

  it("lists the latest started first, and those closed after the rest", async () => {
    const closed = session("c1ld", "Closed", { started: 9, running: false, state: "stopped" });
    const asleep = session("a5sl", "Asleep", { started: 0, running: false, state: "sleeping" });

    expect(await completed([closed, asleep, fix, docs], "")).toEqual([
      "#p7q9",
      "#k2m4",
      "#a5sl",
      "#c1ld",
    ]);
  });

  it("puts a better match before a later start", async () => {
    const named = session("zzzz", "docs", { started: 0 });
    const inside = session("yyyy", "Read mydocs", { started: 5 });

    expect(await completed([inside, named], "docs")).toEqual(["#zzzz", "#yyyy"]);
  });

  it("leaves out the conversation it is written in, and a session without a code", async () => {
    const { code: _, ...uncoded } = session("none", "No code");
    const earlier = session("k2m4", "Fix the login", { id: "earlier", running: false });

    expect(await completed([fix, earlier, docs, uncoded], "", fix.id)).toEqual(["#p7q9"]);
  });

  it("offers a continued conversation once, as its latest session", async () => {
    const earlier = session("k2m4", "Before", { id: "earlier", started: 0, state: "stopped" });

    const items = await sessionProvider(
      () => [earlier, fix],
      () => undefined,
    ).complete("", { signal: new AbortController().signal });

    expect((items as CompletionItem[]).map((item) => item.label)).toEqual(["Fix the login"]);
  });

  it("leaves a number alone, as an issue's or a pull request's", async () => {
    const numbered = session("87wv", "Finish #95");

    expect(await completed([numbered], "87")).toEqual([]);
    expect(await completed([numbered], "95")).toEqual([]);
    expect(await completed([numbered], "87w")).toEqual(["#87wv"]);
  });
});

describe("the machine's sessions named in a text", () => {
  const fix = session("k2m4", "Fix the login");
  const docs = session("p7q9", "Write the docs");

  function linked(sessions: Session[], own?: string) {
    const chat: { references: TextReferences | null } = { references: null };
    const opened: string[] = [];
    const listed = { sessions };
    const look = offerSessionLinks(
      chat,
      () => listed.sessions,
      () => own,
      (one) => opened.push(one.id),
    );
    const names = (text: string) =>
      chat.references?.find(text).map(({ from, to }) => text.slice(from, to));
    return { chat, opened, listed, look, names };
  }

  it("are found by their codes and called by their names", () => {
    const { chat, names } = linked([fix, docs]);

    expect(names("ask #k2m4, then `#p7q9`.")).toEqual(["#k2m4", "#p7q9"]);
    expect(chat.references?.find("ask #k2m4")).toEqual([
      { from: 4, to: 9, title: "Fix the login" },
    ]);
  });

  it("are found right beside Japanese", () => {
    expect(linked([fix]).names("続きは#k2m4で。（#k2m4）")).toEqual(["#k2m4", "#k2m4"]);
  });

  it("are not found in a longer word, an address or a path", () => {
    const { names } = linked([fix]);

    for (const text of [
      "#k2m4s",
      "#k2m4-old",
      "a#k2m4",
      "##k2m4",
      "https://x.dev/#k2m4",
      "a.md#k2m4",
    ])
      expect(names(text)).toEqual([]);
  });

  it("leave out codes of no session, numbers, and the session's own", () => {
    const { names } = linked([fix, docs, session("2345", "Numbered")], docs.id);

    expect(names("#zzzz #2345 #p7q9 #k2m4")).toEqual(["#k2m4"]);
  });

  it("open the latest session of the conversation, as it is when clicked", () => {
    const { chat, opened, listed } = linked([fix]);

    listed.sessions = [fix, session("k2m4", "Fix the login", { id: "next", started: 5 })];
    chat.references?.open("#k2m4");
    listed.sessions = [];
    chat.references?.open("#k2m4");

    expect(opened).toEqual(["next"]);
  });

  it("are given to the chat anew only when a code or a name changed", () => {
    const { chat, listed, look, names } = linked([fix]);
    const first = chat.references;

    listed.sessions = [{ ...fix, state: "working", completed: 3 }];
    look();
    expect(chat.references).toBe(first);

    listed.sessions = [fix, docs];
    look();
    expect(chat.references).not.toBe(first);
    expect(names("#p7q9")).toEqual(["#p7q9"]);
  });
});
