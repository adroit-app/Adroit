// Decode the borrowed terminal wire away from the page's event loop.
import init, { input, scroll, Terminal } from "../wasm/adroit_term_view.js";
import wasm from "../wasm/adroit_term_view_bg.wasm?url&inline";
import type { Palette } from "./attach.ts";
import type { CellSize, ImageTexture, ImageUpdate, Update } from "./model.ts";

export type Job =
  | { op: "start"; rows: number; cols: number; cellSize?: CellSize; palette?: Palette }
  | { op: "theme"; palette: Palette }
  | { op: "feed"; bytes: ArrayBuffer }
  | { op: "input"; json: string }
  | { op: "scroll"; rows: number }
  | { op: "finish" };
export type Request = Job & { id: number };
export interface Reply {
  id: number;
  update?: Update;
  ms: number;
  error?: string;
  bytes?: ArrayBuffer;
}

const worker = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(reply: Reply, transfer?: Transferable[]): void;
};
const ready = init({ module_or_path: wasm });
let screen: Terminal | undefined;
worker.onmessage = async ({ data }) => {
  try {
    await ready;
    const start = performance.now();
    switch (data.op) {
      case "start":
        screen?.free();
        screen = new Terminal(data.rows, data.cols);
        if (data.cellSize) screen.metrics(data.cellSize.width, data.cellSize.height);
        if (data.palette) screen.theme(JSON.stringify(data.palette));
        worker.postMessage({ id: data.id, ms: performance.now() - start });
        break;
      case "theme":
      case "feed": {
        if (!screen) throw new Error("the terminal shadow has not been started");
        if (data.op === "feed") screen.feed(new Uint8Array(data.bytes));
        else screen.theme(JSON.stringify(data.palette));
        const native = JSON.parse(screen.update()) as Omit<Update, "images"> & {
          images?: Omit<ImageUpdate, "textures"> & {
            textures: Array<Omit<ImageTexture, "blob"> & { png: string }>;
          };
        };
        const update: Update = {
          ...native,
          images: native.images && {
            ...native.images,
            textures: native.images.textures.map(({ png, ...texture }) => ({
              ...texture,
              blob: new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], {
                type: "image/png",
              }),
            })),
          },
        };
        worker.postMessage({ id: data.id, update, ms: performance.now() - start });
        break;
      }
      case "finish":
        screen?.finish();
        worker.postMessage({ id: data.id, ms: performance.now() - start });
        break;
      case "scroll":
      case "input": {
        const bytes = data.op === "input" ? input(data.json) : scroll(data.rows);
        const owned = new Uint8Array(bytes);
        worker.postMessage({ id: data.id, bytes: owned.buffer, ms: performance.now() - start }, [
          owned.buffer,
        ]);
        break;
      }
    }
  } catch (error) {
    worker.postMessage({ id: data.id, ms: 0, error: String(error) });
  }
};
