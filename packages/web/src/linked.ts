// Keeping the page linked to its machine: a link the machine closes, as it
// does when the server is replaced, is made again.

/** A link, as far as keeping it needs. */
export interface Closable {
  /** Resolves with why the link closed, once it has. */
  closed(): Promise<string>;
}

export interface Linking<Link extends Closable> {
  connect(): Promise<Link>;
  /** Told each link once it is made. */
  linked(link: Link): void;
  /** Told why a link closed, before another is tried. */
  lost(reason: string): void;
  /** Told why a try to link failed, before the next. */
  failed?(reason: string): void;
  wait(ms: number): Promise<void>;
  /** Whether the link is wanted no more; asked before each try. */
  over?(): boolean;
}

/** The first wait before trying again, doubled each time up to `LONGEST`. */
const FIRST = 500;
const LONGEST = 5000;

/** Links, and links again each time the link closes, until it is over. */
export async function keepLinked<Link extends Closable>(linking: Linking<Link>): Promise<void> {
  for (;;) {
    let wait = FIRST;
    let link: Link;
    for (;;) {
      if (linking.over?.()) return;
      try {
        link = await linking.connect();
        break;
      } catch (error) {
        linking.failed?.(error instanceof Error ? error.message : String(error));
        await linking.wait(wait);
        wait = Math.min(wait * 2, LONGEST);
      }
    }
    linking.linked(link);
    linking.lost(await link.closed());
  }
}
