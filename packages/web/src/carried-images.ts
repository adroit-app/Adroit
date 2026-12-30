import type { AttachedImage } from "@adroit-app/chat-core";

/** Images attached to a prompt not sent yet, from a view that closes to the one opened in its place. */
export class CarriedImages {
  readonly #held = new Map<string, AttachedImage[]>();

  /** Holds what a closing view had `attached`, before what it had yet to take over itself. */
  hold(key: string, attached: readonly AttachedImage[]): void {
    this.#held.set(key, [...attached, ...(this.#held.get(key) ?? [])]);
  }

  /** Gives each image to `attach` in turn, holding it until taken in, unless another view takes over. */
  async handOver(key: string, attach: (files: File[]) => Promise<void>): Promise<void> {
    const images = this.#held.get(key);
    if (!images) return;
    for (let image = images[0]; image; image = images[0]) {
      await attach([fileOf(image)]);
      if (this.#held.get(key) !== images) return;
      images.shift();
    }
    this.#held.delete(key);
  }

  drop(key: string): void {
    this.#held.delete(key);
  }
}

function fileOf({ name, mimeType, data }: AttachedImage): File {
  const bytes = Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
  return new File([bytes], name, { type: mimeType });
}
