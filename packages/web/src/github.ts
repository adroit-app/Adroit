// What GitHub holds open of a session's repository, asked of the machine on
// the `github` stream (crates/protocol/src/github.rs).

import type { JsonChannel } from "./sessions.ts";

export type Listing = "pulls" | "issues";

export type GithubRequest =
  | { op: "list"; path: string; listing: Listing }
  | { op: "thread"; path: string; listing: Listing; number: number };

export type GithubReply =
  | { op: "listed"; slug: string; items: Item[] }
  | { op: "thread"; thread: Thread }
  | { op: "failed"; reason: string };

export interface Item {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  labels: Label[];
  assignees: string[];
  milestone?: string;
  pull?: Pull;
}

export interface Label {
  name: string;
  color: string;
}

export interface Pull {
  head: string;
  base: string;
  additions: number;
  deletions: number;
  changed_files: number;
  review?: "required" | "changes_requested" | "approved";
  requested: string[];
  checks: { passed: number; failed: number; pending: number; failing: string[] };
}

export interface Thread {
  item: Item;
  state: string;
  body: Post;
  said: Post[];
  images: Image[];
  files: FileChange[];
  checks: Check[];
}

export interface Post {
  author: string;
  did: "opened" | "commented" | "approved" | "changes_requested" | "reviewed" | "dismissed";
  at: string;
  body: string;
  on?: { path: string; line?: number };
}

export interface Image {
  address: string;
  mime_type: string;
  data: string;
}

export interface FileChange {
  path: string;
  status: string;
  previous?: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface Check {
  name: string;
  by: string;
  outcome: "failed" | "pending" | "passed" | "skipped";
  link: string;
  said: string;
}

export interface Github {
  /** What the machine answers to `request`, in the order asked. */
  ask(request: GithubRequest): Promise<GithubReply>;
  close(): void;
}

const STOPPED: GithubReply = { op: "failed", reason: "the machine stopped answering" };

/** Asks GitHub through the machine on `stream`. */
export function askGithub(stream: JsonChannel): Github {
  const waiting: Array<(reply: GithubReply) => void> = [];
  let ended = false;
  const end = () => {
    ended = true;
    for (const answered of waiting.splice(0)) answered(STOPPED);
  };
  (async () => {
    try {
      for (;;) {
        const reply = await stream.recvJson<GithubReply>();
        if (reply === undefined) break;
        waiting.shift()?.(reply);
      }
    } catch {
      // The stream failed: what is still asked is answered below.
    } finally {
      end();
      stream.close();
    }
  })();
  return {
    ask(request) {
      if (ended) return Promise.resolve(STOPPED);
      return new Promise((answered) => {
        waiting.push(answered);
        stream.sendJson(request).catch(() => {});
      });
    },
    close() {
      end();
      stream.close();
    },
  };
}

/** How a pull request's checks stand, failures first; empty when none ran. */
export function checksSummary(item: Item): string {
  const checks = item.pull?.checks;
  if (checks === undefined) return "";
  return [
    checks.failed > 0 ? `✗ ${checks.failed}` : "",
    checks.pending > 0 ? `… ${checks.pending}` : "",
    checks.passed > 0 ? `✓ ${checks.passed}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** `markdown` with each image the machine fetched shown from its bytes rather than its address. */
export function withImages(markdown: string, images: readonly Image[]): string {
  if (images.length === 0) return markdown;
  const byAddress = new Map(images.map((image) => [image.address, image]));
  // Longest first, and only where the address ends: one address may begin
  // another.
  const addresses = [...byAddress.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(${addresses.map((address) => address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=[\\s)"'<>\\]]|$)`,
    "g",
  );
  return markdown.replace(pattern, (address) => {
    const image = byAddress.get(address);
    return image === undefined ? address : `data:${image.mime_type};base64,${image.data}`;
  });
}

/**
 * `markdown` as GitHub shows it, for a renderer that shows HTML as written:
 * comments left out and `<img>` tags made Markdown images. Other HTML is
 * left to be shown as text rather than drawn, since a post is anyone's.
 */
export function readable(markdown: string): string {
  // Code is matched first and kept as written: a fence runs to its closing
  // fence or to the end, a span to the same run of backticks.
  const code = /(^|\n)(```|~~~)[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)|(`+)[^`][\s\S]*?\4/g;
  let shown = "";
  let from = 0;
  for (const kept of markdown.matchAll(code)) {
    shown += html(markdown.slice(from, kept.index)) + kept[0];
    from = kept.index + kept[0].length;
  }
  return shown + html(markdown.slice(from));
}

function html(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/<img\b[^>]*>/gi, (tag) => {
    const attribute = (name: string) =>
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    const src = attribute("src");
    if (src === null) return tag;
    const alt = attribute("alt");
    return `![${alt?.[1] ?? alt?.[2] ?? ""}](${src[1] ?? src[2]})`;
  });
}
