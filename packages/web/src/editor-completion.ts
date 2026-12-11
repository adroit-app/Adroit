// What completes a word written in the desktop app's editor: the chat's own
// completion providers are asked, as its composer asks them, and their items
// are offered to the editor to show its own way.

import { type CompletionItem, type ContentBlock, resourceLinks } from "@adroit-app/chat-core";

/** Asks the providers of `trigger` what completes `query`. */
export type Complete = (
  trigger: string,
  query: string,
  signal: AbortSignal,
) => Promise<CompletionItem[]>;

/** One item as the editor offers it. */
export interface Offered {
  word: string;
  abbr: string;
  menu: string;
}

/** The editor's `offer` request. */
export interface Offer {
  op: "offer";
  word: string;
  column: number;
  items: Offered[];
}

/** Whether `word` is written in `text` as a word of its own. */
function writtenWhole(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const before = at === 0 ? "" : text.charAt(at - 1);
    const after = text.charAt(at + word.length);
    if (/^\s?$/.test(before) && /^\s?$/.test(after)) return true;
  }
  return false;
}

/** The most items kept to send resources for, the latest offered. */
const KEPT = 500;

export class EditorCompletion {
  readonly #complete: Complete;
  readonly #triggers: () => readonly string[];
  #asking: AbortController | undefined;
  #offered: CompletionItem[] = [];

  constructor(complete: Complete, triggers: () => readonly string[]) {
    this.#complete = complete;
    this.#triggers = triggers;
  }

  /**
   * The offer of what completes `word`, written from `column`; none when no
   * trigger starts it, nothing completes it, or a later word overtook it.
   */
  async offer(word: string, column: number): Promise<Offer | undefined> {
    this.#asking?.abort();
    const trigger = this.#triggers()
      .filter((one) => one !== "" && word.startsWith(one))
      .sort((a, b) => b.length - a.length)[0];
    if (trigger === undefined) return undefined;
    const asking = new AbortController();
    this.#asking = asking;
    let items: CompletionItem[];
    try {
      items = await this.#complete(trigger, word.slice(trigger.length), asking.signal);
    } catch {
      return undefined;
    }
    if (asking.signal.aborted || items.length === 0) return undefined;
    this.#offered = [...items, ...this.#offered].slice(0, KEPT);
    return {
      op: "offer",
      word,
      column,
      items: items.map((item) => ({
        // A directory is left open, so completing goes on inside it.
        word: item.kind === "directory" ? item.insertText : `${item.insertText} `,
        abbr: item.label,
        menu: item.detail ?? item.kind,
      })),
    };
  }

  /** The resources to send beside `text` for the offered items still written in it. */
  resources(text: string): ContentBlock[] {
    return resourceLinks(
      text,
      this.#offered.filter((item) => item.uri !== undefined && writtenWhole(text, item.insertText)),
    );
  }
}
