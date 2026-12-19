// An image on its own over the page, in the viewer the Chat shows its own in.

import type { OpenImage } from "@adroit-app/chat-core";
import type { ImageActions } from "@adroit-app/chat-ui";
import { element } from "./dom.ts";
import { themeKind } from "./theme.ts";

/** Shows `image` until the user closes it, stepping through the `images` it is one of. */
export function showImage(
  image: OpenImage,
  images: readonly OpenImage[],
  actions: ImageActions | null,
): void {
  const viewer = element("adroit-image-viewer", {
    closable: true,
    image,
    images,
    actions,
    theme: themeKind(),
  });
  const dialog = element("dialog", { className: "image-preview", ariaLabel: "Image" }, viewer);
  viewer.addEventListener("close", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", (event) => {
    if (event.target === dialog) dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  viewer.focus();
}
