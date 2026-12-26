// The machine's other sessions as a prompt names them: `#` and the code.

import type { CompletionProvider } from "@adroit-app/chat-core";
import { folded, matchWords, wordsOf } from "./match.ts";
import { isClosed, type Session } from "./sessions.ts";
import { baseName, sessionName } from "./tree-rows.ts";

/** As many as a list can be looked through; typing on finds the rest. */
const SHOWN = 50;

/**
 * Completes `#` with the codes of `sessions`, found by code, name or folder.
 * `own` is the session the prompt is written in, which is not offered.
 */
export function sessionProvider(
  sessions: () => readonly Session[],
  own: () => string | undefined,
): CompletionProvider {
  return {
    trigger: "#",
    complete(query) {
      // `#95` is an issue: Enter after it must not take a session for it.
      if (/^\d+$/.test(query)) return [];
      const words = wordsOf(query);
      const listed = sessions();
      const ownCode = listed.find((one) => one.id === own())?.code;
      const latest = new Map<string, Session>();
      for (const one of listed) {
        if (!one.code || one.code === ownCode) continue;
        const known = latest.get(one.code);
        if (!known || known.started < one.started) latest.set(one.code, one);
      }
      return [...latest]
        .flatMap(([code, session]) => {
          const name = sessionName(session);
          const matched = matchWords(words, {
            name: folded(name),
            path: folded(session.cwd),
            also: [folded(code)],
          });
          return matched
            ? [{ code, name, session, cost: matched.cost, closed: isClosed(session) }]
            : [];
        })
        .sort(
          (a, b) =>
            Number(a.closed) - Number(b.closed) ||
            a.cost - b.cost ||
            b.session.started - a.session.started,
        )
        .slice(0, SHOWN)
        .map(({ code, name, session }) => ({
          label: name,
          insertText: `#${code}`,
          detail: `${code} · ${baseName(session.cwd)}`,
          kind: "session",
        }));
    },
  };
}
