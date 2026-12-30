// The machine's other sessions as text names them: `#` and the code, offered
// in a prompt and opened from it and from the conversation.

import type { CompletionProvider, TextReferences } from "@adroit-app/chat-core";
import { folded, matchWords, wordsOf } from "./match.ts";
import { isClosed, type Session } from "./sessions.ts";
import { baseName, sessionName } from "./tree-rows.ts";

/** As many as a list can be looked through; typing on finds the rest. */
const SHOWN = 50;

/** The latest session of each code, but for that of `own`, the session the text belongs to. */
function named(sessions: readonly Session[], own: string | undefined): Map<string, Session> {
  const ownCode = sessions.find((one) => one.id === own)?.code;
  const latest = new Map<string, Session>();
  for (const one of sessions) {
    if (!one.code || one.code === ownCode) continue;
    const known = latest.get(one.code);
    if (!known || known.started < one.started) latest.set(one.code, one);
  }
  return latest;
}

// Not within a word, an address or a path, as `page#k2m4` and `/#k2m4` are.
const WRITTEN = /(?<![\w#/&.-])#([a-z0-9]{4})(?![\w-])/g;

/**
 * Keeps the codes of `sessions` that a text names links on `chat`, opened with
 * `open`. What it returns looks at the sessions again, once they may have
 * changed: the Chat reads its whole text anew when it is given others, so it
 * is given them only when what a code leads to or is called has.
 */
export function offerSessionLinks(
  chat: { references: TextReferences | null },
  sessions: () => readonly Session[],
  own: () => string | undefined,
  open: (session: Session) => void,
): () => void {
  let known = "";
  const look = () => {
    const latest = named(sessions(), own());
    // `#2345` is an issue, as it is where codes are completed.
    for (const code of latest.keys()) if (/^\d+$/.test(code)) latest.delete(code);
    const now = JSON.stringify([...latest].map(([code, one]) => [code, sessionName(one)]).sort());
    if (now === known) return;
    known = now;
    const names = new Map([...latest].map(([code, one]) => [code, sessionName(one)]));
    chat.references = {
      find: (text) =>
        [...text.matchAll(WRITTEN)].flatMap((found) => {
          const title = names.get(found[1] ?? "");
          return title === undefined
            ? []
            : [{ from: found.index, to: found.index + found[0].length, title }];
        }),
      // Looked up as it is clicked: the conversation may have been continued since.
      open: (reference) => {
        const session = named(sessions(), own()).get(reference.slice(1));
        if (session) open(session);
      },
    };
  };
  look();
  return look;
}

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
      const latest = named(sessions(), own());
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
