// The Chat's requests of its host, answered where each belongs: the session's
// paths by the machine it runs on, over the link's `host` stream.

import type { CompletionItem, CompletionProvider, FileFinder } from "@adroit-app/chat-core";
import { linkOf } from "@adroit-app/chat-core";
import { fileFinder, type HostTransport, pathProvider } from "@adroit-app/chat-core/host";
import type { Link } from "@adroit/link";

export type HostReply = { op: "answered"; value: unknown } | { op: "refused"; reason: string };

/** The requests a machine answers, each on a `host` stream of its own. */
export function machineHost(link: Pick<Link, "ask">): HostTransport {
  return {
    async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      const reply = await link.ask<HostReply>("host", { command, args: args ?? null });
      if (reply.op === "refused") throw new Error(reply.reason);
      // The value's shape is the request's, as adroit-chat answers it.
      return reply.value as T;
    },
  };
}

/** What of `<adroit-chat>` the session's paths are offered through. */
export interface PathsShown {
  cwd: string | null;
  completionProviders: CompletionProvider[];
  fileFinder: FileFinder | null;
}

const offered = new WeakSet<CompletionProvider>();

/**
 * Offers the paths under `cwd`, the session's folder, through `host`: after
 * `@`, and for a path the user clicks. The paths of a session shown before
 * are dropped; every other completion is kept.
 */
export function offerSessionPaths(chat: PathsShown, host: HostTransport, cwd: string): void {
  const paths = pathProvider(host, { root: cwd });
  offered.add(paths);
  chat.cwd = cwd;
  chat.completionProviders = [
    ...chat.completionProviders.filter((provider) => !offered.has(provider)),
    paths,
  ];
  chat.fileFinder = fileFinder(host, { root: cwd });
}

/** Where a draft's session would start: its folder, empty for scratch, or a new worktree of it. */
export interface DraftStart {
  cwd: string;
  worktree: boolean;
}

/** Offers the paths under the folder a draft starts in, as `starts` tells it, after `@`. */
export function draftPaths(host: HostTransport, starts: () => DraftStart): CompletionProvider {
  const completedIn = new WeakMap<CompletionItem, string>();
  return {
    trigger: "@",
    async complete(query, context) {
      const { cwd } = starts();
      if (!cwd) return [];
      const items = await pathProvider(host, { root: cwd }).complete(query, context);
      const listed = Array.isArray(items) ? items : [];
      for (const item of listed) completedIn.set(item, cwd);
      return listed;
    },
    // The start can change after a path was taken. A link would then lead the
    // agent out of where it works, to the file of the same path in the folder
    // chosen before or in the worktree the new one is made from.
    resolve(item) {
      const { cwd, worktree } = starts();
      const elsewhere =
        completedIn.get(item) !== cwd || (worktree && !item.insertText.startsWith("@../"));
      return item.uri && !elsewhere ? linkOf(item, item.uri) : [];
    },
  };
}
