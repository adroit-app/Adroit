import type { CompletionItem } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { sessionProvider } from "./session-mentions.ts";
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
