// The Chat's requests that open, choose or copy something for the user,
// answered beside the window they look at: by the desktop app's shell, or by
// the page itself in a browser.

import type { Invoke } from "@adroit/link/shell";
import type { OpenImage } from "@adroit-app/chat-core";
import {
  type HostTransport,
  imagePicker,
  systemImageActions,
  systemOpener,
} from "@adroit-app/chat-core/host";
import type { ImageActions, OpenLocation } from "@adroit-app/chat-ui";

/** What of `<adroit-chat>` the window's requests are answered through. */
export interface WindowShown {
  openLocation: ((location: OpenLocation) => boolean | undefined) | null;
  openLink: ((url: string) => boolean | undefined) | null;
  pickImages: (() => Promise<Array<Blob | { refused: string }>>) | null;
  imageActions: ImageActions | null;
}

/** What is beside the window. */
export interface WindowSide {
  /** The desktop app's shell; none in a browser. */
  shell?: HostTransport;
  /** Whether the session runs on the machine the window is on. */
  onThisMachine: boolean;
  /** Shows a file of the session's machine in the window's own file view. */
  showFile(path: string): void;
  /** Opens what the session's machine serves to itself, where the window can; whether it did. */
  openLocal?(url: string): boolean;
  /** Opens a link in a tab of its own, as a page can. */
  openTab(url: string): void;
  /** Offers files to the system's share sheet, where the page can. */
  share?(files: File[]): Promise<void>;
  failed(what: string, error: unknown): void;
}

/** Offers the window's image chooser even before a draft has a session. */
export function offerImagePicker(
  chat: Pick<WindowShown, "pickImages">,
  shell?: HostTransport,
): void {
  chat.pickImages = shell ? imagePicker(shell) : null;
}

/** Answers on `chat` what the Chat asks of the window it is in. */
export async function offerWindowRequests(chat: WindowShown, side: WindowSide): Promise<void> {
  const { shell } = side;
  const opener = shell ? systemOpener(shell) : undefined;
  chat.openLocation = (location) => {
    const path = location.absolutePath ?? location.path;
    if (!path.startsWith("/")) return undefined;
    if (opener && side.onThisMachine) {
      opener.openFile(path).catch((error) => side.failed("The file could not be opened", error));
    } else {
      side.showFile(path);
    }
    return true;
  };
  chat.openLink = (url) => {
    if (side.openLocal?.(url)) return true;
    if (opener) {
      opener.openLink(url).catch((error) => side.failed("The link could not be opened", error));
    } else {
      side.openTab(url);
    }
    return true;
  };
  offerImagePicker(chat, shell);
  chat.imageActions = shell
    ? elsewhere(await systemImageActions(shell), side.onThisMachine)
    : pageShare(side.share);
}

/**
 * The shell's actions on an image of a session on another machine: from its
 * bytes, as a path names a file of that machine, not one here.
 */
function elsewhere(
  actions: Awaited<ReturnType<typeof systemImageActions>>,
  onThisMachine: boolean,
): ImageActions {
  if (onThisMachine) return actions;
  const { reveal: _here, share, openWithApp, ...rest } = actions;
  const bytes = ({ path: _there, ...image }: OpenImage): OpenImage => image;
  return {
    ...rest,
    openWithApp: (image) => openWithApp(bytes(image)),
    ...(share ? { share: (image, anchor) => share(bytes(image), anchor) } : {}),
  };
}

/** The page's own share sheet, where it has one; the page's clipboard serves the rest. */
function pageShare(share: WindowSide["share"]): ImageActions | null {
  if (!share) return null;
  return { share: async (image) => share([fileOf(image)]) };
}

function fileOf(image: OpenImage): File {
  const inline = image.src?.match(/^data:([^;,]+);base64,(.*)$/);
  const data = image.data ?? inline?.[2];
  if (data === undefined) throw new Error("The image has no bytes to share");
  const type = image.mimeType ?? inline?.[1] ?? "image/png";
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const name = image.name ?? image.path?.split("/").pop() ?? "image";
  return new File([bytes], name, { type });
}

/** The desktop app's shell, as the Chat's host beside the window. */
export function shellHost(invoke: Invoke): HostTransport {
  return {
    invoke: (command, args) => invoke("chat_host", { command, args: args ?? null }),
  };
}
