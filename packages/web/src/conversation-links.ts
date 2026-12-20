// The links a conversation leads to: where each goes, what it is called
// there, and whether the user or the agent brought it up.

import {
  type ChatState,
  type ContentBlock,
  type ToolEntry,
  toolInput,
  toolOutput,
  toolTerminals,
} from "@adroit-app/chat-core";

/** `url` as the window reaches it, on the host of `base`. */
export function reachedAt(url: string, base: string): string {
  const reached = new URL(url);
  reached.hostname = new URL(base).hostname;
  return reached.href;
}

export interface ConversationLink {
  url: string;
  /** A pull or merge request, an issue, what this machine serves, or any other page. */
  kind: "pull" | "issue" | "page" | "local";
  title: string;
  /** Where it is, or what serves it; none when the title says so already. */
  where: string | null;
  /** Who brought it up: the user, the agent, or the agent by making what it leads to. */
  from: "you" | "agent" | "made";
  /** How many messages have it. */
  times: number;
  /** When it was last brought up, in ms since the epoch; none when not known. */
  at: number | null;
  /** The last entry of the conversation that has it. */
  entry: string;
}

interface Found {
  url: string;
  title: string | null;
}

/** The links of `state`'s conversation, the last brought up first. */
export function conversationLinks(state: ChatState): ConversationLink[] {
  const links = new Map<string, ConversationLink & { named: boolean }>();
  let clock: number | null = null;
  const add = (found: Found, from: ConversationLink["from"], entry: string, served?: string) => {
    const place = placeOf(found.url);
    if (!place) return;
    const had = links.get(place.key);
    const title = named(found, place) ? unmarked(found.title) : null;
    const again = had?.entry === entry;
    const kept = title === null && had?.named ? had.title : title;
    const where = served ?? (kept === null ? null : place.where);
    links.delete(place.key);
    links.set(place.key, {
      url: place.url,
      kind: had?.kind === "pull" ? "pull" : place.kind,
      title: kept ?? place.where,
      named: kept !== null,
      where: where ?? (place.kind === "local" ? (had?.where ?? null) : null),
      from: had?.from === "made" || from === "made" ? "made" : had?.from === "you" ? "you" : from,
      times: (had?.times ?? 0) + (again ? 0 : 1),
      at: clock ?? had?.at ?? null,
      entry,
    });
  };
  const served = new Set(
    (state.background ?? []).flatMap((one) =>
      one.type === "terminal" && typeof one.terminalId === "string" ? [one.terminalId] : [],
    ),
  );
  for (const entry of state.entries) {
    if (entry.kind === "user") clock = entry.at?.time ?? clock;
    if (entry.kind === "turn") clock = entry.times?.startedAt ?? clock;
    if (entry.kind === "user" || entry.kind === "agent") {
      for (const found of inMessage(entry.content))
        add(found, entry.kind === "user" ? "you" : "agent", entry.id);
      continue;
    }
    if (entry.kind !== "tool") continue;
    clock = entry.times?.endedAt ?? entry.times?.startedAt ?? clock;
    const made = madeBy(entry, state);
    if (made) add(made, "made", entry.id);
    const fetched = entry.toolKind === "fetch" ? field(entry.rawInput, "url") : null;
    if (fetched !== null) add({ url: fetched, title: null }, "agent", entry.id);
    for (const id of toolTerminals(entry)) {
      const terminal = state.terminals[id];
      if (!served.has(id) || !terminal) continue;
      for (const found of inText(withoutColour(terminal.output)))
        if (placeOf(found.url)?.kind === "local")
          add(found, "agent", entry.id, terminal.command ?? undefined);
    }
  }
  return [...links.values()].reverse().map(({ named: _, ...link }) => link);
}

/** What `tool` opened on a forge, by the address it answered with. */
function madeBy(tool: ToolEntry, state: ChatState): Found | null {
  if (tool.status === "failed") return null;
  const input = toolInput(tool)?.text ?? "";
  const command = field(tool.rawInput, "command") !== null ? input : "";
  const byCommand = /\b(?:gh|glab)\b[^\n;|&]*\b(?:pr|mr|issue) (?:create|new)\b/.test(command);
  if (!byCommand && !/create_(?:pull_request|merge_request|issue)$/.test(tool.name ?? ""))
    return null;
  const output = [
    toolOutput(tool)?.text ?? "",
    ...toolTerminals(tool).map((id) => state.terminals[id]?.output ?? ""),
  ].join("\n");
  const found = inText(withoutColour(output)).findLast((one) => {
    const kind = placeOf(one.url)?.kind;
    return kind === "pull" || kind === "issue";
  });
  if (!found) return null;
  const [, , quoted, bare] =
    /\s(?:--title|-t)[ =](?:(["'])(.+?)\1|([^\s"'$]+))/.exec(command) ?? [];
  const title = byCommand ? (quoted ?? bare ?? null) : field(tool.rawInput, "title");
  // What the shell would have filled in is not what it is called.
  return { url: found.url, title: title !== null && /[$`]/.test(title) ? null : title };
}

function field(value: unknown, name: string): string | null {
  if (typeof value !== "object" || value === null) return null;
  const held: unknown = Reflect.get(value, name);
  return typeof held === "string" ? held : null;
}

const withoutColour = (output: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's output is coloured by them.
  output.replace(/\u001b\[[0-9;]*m/g, "");

// The Chat replaces what a message holds when it grows, so what was read of it holds.
const read = new WeakMap<readonly ContentBlock[], Found[]>();

function inMessage(blocks: readonly ContentBlock[]): Found[] {
  const known = read.get(blocks);
  if (known) return known;
  // Joined first: a message comes in pieces, which may part a link.
  const texts = blocks.flatMap((block) =>
    block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  );
  const found = [
    ...inText(texts.join("")),
    ...blocks.flatMap((block) =>
      block.type === "resource_link" && typeof block.uri === "string"
        ? [{ url: block.uri, title: typeof block.name === "string" ? block.name : null }]
        : [],
    ),
  ];
  read.set(blocks, found);
  return found;
}

const MARKDOWN =
  /\[((?:[^[\]]|\[[^\]]*\]){1,300})\]\(\s*<?((?:https?:\/\/|www\.)(?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+["'][^"'\n]*["'])?\s*\)/gi;
// Ends where an address may not go on, and at what is not ASCII: Japanese
// follows an address with no space between.
const BARE = /(?:https?:\/\/|(?<![\w.@/-])www\.)[\w\-.~:/?#[\]@!$&'()*+,;=%]+/gi;
/** What an XML namespace is told by: an address nothing leads to. */
const NAMESPACE = /\bxmlns(?::[\w.-]+)?\s*=\s*\\?(["'])[^"'\\]*\\?\1/gi;
const NUMBERED = /(?<![\w./-])([\w.-]+\/[\w.-]+)#(\d+)\b/g;

function inText(text: string): Found[] {
  const found: (Found & { at: number })[] = [];
  const take = (pattern: RegExp, make: (match: string[]) => Found) => (held: string) =>
    held.replace(pattern, (...args) => {
      const match = args.slice(
        0,
        args.findIndex((one) => typeof one === "number"),
      );
      const at = Number(args[match.length]);
      found.push({ ...make(match), at });
      return " ".repeat(String(args[0]).length);
    });
  const left = take(MARKDOWN, ([, title = "", url = ""]) => ({ url, title }))(
    text.replace(NAMESPACE, " "),
  );
  const rest = take(BARE, ([url]) => ({ url: ended(url ?? ""), title: null }))(left);
  take(NUMBERED, ([, repository, number]) => ({
    url: `https://github.com/${repository}/issues/${number}`,
    title: null,
  }))(rest);
  return found.sort((a, b) => a.at - b.at).map(({ url, title }) => ({ url, title }));
}

/** `url` without what the sentence around it put at its end. */
function ended(url: string): string {
  let end = url;
  for (;;) {
    const cut = end.replace(/[.,;:!?*_~'&]+$/, "");
    const last = cut.at(-1);
    const opening = last === ")" ? "(" : last === "]" ? "[" : undefined;
    const closes =
      opening !== undefined &&
      last !== undefined &&
      cut.split(last).length > cut.split(opening).length;
    if (!closes) return cut;
    end = cut.slice(0, -1);
  }
}

interface Place {
  /** The same for every address that leads there. */
  key: string;
  url: string;
  kind: ConversationLink["kind"];
  where: string;
}

const LOCAL = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/;

function placeOf(address: string): Place | null {
  const url = parsed(/^www\./i.test(address) ? `https://${address}` : address);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  const local = LOCAL.test(url.hostname);
  if (!local && !/^[^.].*\.[^.]+$/.test(url.hostname)) return null;
  const path = readable(url.pathname.replace(/\/$/, ""));
  if (local)
    return {
      key: `${url.host}${path}${url.search}`,
      url: url.href,
      kind: "local",
      where: `${url.host}${path}`,
    };
  const [whole, repository, kind, number] =
    /^\/([^/]+\/[^/]+)(?:\/-)?\/(pull|issues|merge_requests)\/(\d+)(?=\/|$)/.exec(url.pathname) ??
    [];
  if (whole !== undefined)
    return {
      key: `${url.host}/${repository}#${number}`.toLowerCase(),
      url: `${url.origin}${whole}`,
      kind: kind === "issues" ? "issue" : "pull",
      where: `${repository} #${number}`,
    };
  const host = url.host.replace(/^www\./, "");
  return {
    key: `${host}${path}${url.search}${url.hash}`,
    url: url.href,
    kind: "page",
    where: `${host}${path}${url.hash === "" ? "" : readable(url.hash)}`,
  };
}

function parsed(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

function readable(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

const unmarked = (title: string | null) => (title ?? "").replace(/\*\*|__|`/g, "").trim();

/** Whether what `found` is called says more than where it leads. */
function named(found: Found, place: Place): boolean {
  const title = unmarked(found.title);
  if (title === "" || /^(?:here|link|this|PR|issue|こちら|ここ|これ|リンク)$/i.test(title))
    return false;
  if (/^(?:(?:PR|issue|MR) ?)?[#!]?\d+$/i.test(title)) return false;
  return placeOf(title)?.key !== place.key && title.replace(/\s?#/, " #") !== place.where;
}
