// The text files of a machine as an editor reads and writes them, on its
// `file` stream (crates/protocol/src/file.rs).

import type { Saved, TextFiles } from "./edited-file.ts";

export type Over = { is: "any" } | { is: "nothing" } | { is: "version"; version: string };

export type TextRequest =
  | { op: "read_text"; path: string }
  | { op: "write_text"; path: string; text: string; over: Over };

export type TextReply =
  | { op: "text"; text: string; version: string }
  | { op: "written"; version: string }
  | { op: "changed" }
  | { op: "refused"; reason: string };

export type AskText = (request: TextRequest) => Promise<TextReply>;

export function machineText(ask: AskText): TextFiles {
  // The machine names what a file holds by a version, the editor by its text.
  const known = new Map<string, { text: string; version: string }>();
  return {
    async read(path) {
      const reply = await ask({ op: "read_text", path });
      if (reply.op !== "text") throw new Error(reason(reply));
      known.set(path, reply);
      return reply.text;
    },
    async write(path, text, over): Promise<Saved> {
      const held = known.get(path);
      if (typeof over === "string" && held?.text !== over) return { op: "changed" };
      const reply = await ask({
        op: "write_text",
        path,
        text,
        over:
          over === undefined
            ? { is: "any" }
            : over === null || held === undefined
              ? { is: "nothing" }
              : { is: "version", version: held.version },
      });
      if (reply.op === "changed") return reply;
      if (reply.op !== "written") return { op: "refused", reason: reason(reply) };
      known.set(path, { text, version: reply.version });
      return { op: "saved" };
    },
  };
}

function reason(reply: TextReply): string {
  return reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}`;
}
