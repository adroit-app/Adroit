export type PairingState = "connecting" | "closed" | "busy" | "queued";

type Pair = (queued: () => void) => Promise<string>;

/** A code becomes useful only when the server has accepted the request. */
export function pairWhenAccepted(pair: Pair, state: (state: PairingState) => void): Promise<string>;
export function pairWhenAccepted(
  pair: Pair,
  state: (state: PairingState) => void,
  back: () => boolean,
  pause?: () => Promise<void>,
): Promise<string | undefined>;
export async function pairWhenAccepted(
  pair: Pair,
  state: (state: PairingState) => void,
  back: () => boolean = () => false,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 2000)),
): Promise<string | undefined> {
  state("connecting");
  while (!back()) {
    try {
      return await pair(() => {
        if (!back()) state("queued");
      });
    } catch (error) {
      if (String(error).includes("not accepting pairing")) state("closed");
      else if (String(error).includes("too many pairing requests")) state("busy");
      else throw error;
      await pause();
    }
  }
  return undefined;
}
