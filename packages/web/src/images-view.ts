// The images of a conversation, in the details, small; each opens on its own.

import type { OpenImage } from "@adroit-app/chat-core";
import type { DetailView } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";

// Only formats a browser draws without running anything.
const SHOWN_IMAGE = /^image\/(png|jpeg|gif|webp)$/;

/** Shows `image` on its own, beside the `images` it is listed with. */
export type OpenImages = (image: OpenImage, images: readonly OpenImage[]) => void;

export interface ImagesView extends DetailView {
  update(images: Digest["images"]): void;
}

export function imagesView(open: OpenImages): ImagesView {
  const list = element("div", { className: "details-lists" });
  const panel = element("div", { className: "details-overview" }, list);
  return {
    element: panel,
    update(all) {
      const images = all
        .filter((image) => SHOWN_IMAGE.test(image.mimeType))
        .map(({ mimeType, data }): OpenImage => ({ mimeType, data, source: "message" }));
      list.replaceChildren(...(images.length === 0 ? [] : [gallery(images, open)]));
    },
    show() {
      panel.hidden = false;
    },
    hide() {
      panel.hidden = true;
    },
  };
}

function gallery(images: readonly OpenImage[], opened: OpenImages): HTMLElement {
  return element(
    "section",
    { className: "details-list" },
    element("h3", { className: "details-list-title" }, `Images (${images.length})`),
    element(
      "ul",
      { className: "details-list-items images" },
      ...images.map((image, at) => {
        const open = element(
          "button",
          { type: "button", className: "details-list-open", ariaLabel: `Show image ${at + 1}` },
          element("img", {
            className: "details-list-thumb",
            src: `data:${image.mimeType};base64,${image.data}`,
            alt: "",
          }),
        );
        open.addEventListener("click", () => opened(image, images));
        return element("li", { className: "details-list-image" }, open);
      }),
    ),
  );
}
