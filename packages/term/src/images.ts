// The native layout supplies every rectangle; the page only clips and stacks images.
import type { ImageDraw, ImageModel, ImageTexture } from "./model.ts";

export class ImageLayers {
  readonly underBg = layer("under-bg");
  readonly underText = layer("under-text");
  readonly aboveText = layer("above-text");
  readonly #textures = new Map<number, { texture: ImageTexture; url: string }>();
  readonly #draws = new Map<
    string,
    { element: HTMLElement; image: HTMLImageElement; signature: string }
  >();
  draw(model: ImageModel): void {
    const retired: string[] = [];
    for (const [id, cached] of this.#textures) {
      if (model.textures.get(id) !== cached.texture) {
        retired.push(cached.url);
        this.#textures.delete(id);
      }
    }
    for (const [id, texture] of model.textures) {
      if (!this.#textures.has(id))
        this.#textures.set(id, { texture, url: URL.createObjectURL(texture.blob) });
    }
    const used = new Set<string>();
    for (const [name, parent, draws] of [
      ["under-bg", this.underBg, model.underBg],
      ["under-text", this.underText, model.underText],
      ["above-text", this.aboveText, model.aboveText],
    ] as const) {
      draws.forEach((draw, index) => {
        const cached = this.#textures.get(draw.image);
        if (
          !cached ||
          cached.texture.width !== draw.imageSize[0] ||
          cached.texture.height !== draw.imageSize[1]
        )
          return;
        if (draw.src[2] <= 0 || draw.src[3] <= 0 || draw.dst[2] <= 0 || draw.dst[3] <= 0) return;
        const key = `${name}:${index}`;
        used.add(key);
        let one = this.#draws.get(key);
        if (!one) {
          const element = document.createElement("div");
          element.className = "term-picture";
          const image = document.createElement("img");
          image.className = "term-image";
          image.alt = "";
          image.draggable = false;
          element.append(image);
          one = { element, image, signature: "" };
          this.#draws.set(key, one);
        }
        one.element.dataset.imageId = String(draw.image);
        if (one.image.src !== cached.url) one.image.src = cached.url;
        const signature = JSON.stringify(draw);
        if (one.signature !== signature) {
          position(one.element, one.image, draw, cached.texture);
          one.signature = signature;
        }
        const before = parent.children[index] ?? null;
        if (before !== one.element) parent.insertBefore(one.element, before);
      });
    }
    for (const [key, one] of this.#draws)
      if (!used.has(key)) {
        one.element.remove();
        this.#draws.delete(key);
      }
    for (const url of retired) URL.revokeObjectURL(url);
  }
  close(): void {
    for (const cached of this.#textures.values()) URL.revokeObjectURL(cached.url);
    this.#textures.clear();
    this.#draws.clear();
    for (const element of [this.underBg, this.underText, this.aboveText]) element.replaceChildren();
  }
}
function layer(name: string): HTMLElement {
  const element = document.createElement("div");
  element.className = "term-image-layer";
  element.dataset.layer = name;
  element.setAttribute("aria-hidden", "true");
  return element;
}
function position(
  element: HTMLElement,
  image: HTMLImageElement,
  draw: ImageDraw,
  texture: ImageTexture,
): void {
  const [left, top, width, height] = draw.dst;
  Object.assign(element.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
  const scaleX = width / draw.src[2],
    scaleY = height / draw.src[3];
  Object.assign(image.style, {
    left: `${-draw.src[0] * scaleX}px`,
    top: `${-draw.src[1] * scaleY}px`,
    width: `${texture.width * scaleX}px`,
    height: `${texture.height * scaleY}px`,
  });
}
