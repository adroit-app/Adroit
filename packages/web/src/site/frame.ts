// The first document of a frame, and one the worker answers any other with
// until it knows whose it is: has the worker run, gives it a port to
// Adroit's window, and has the document the frame is to show asked for again.

import { FRAME_PATH, type Hello, type Mine, type Retire } from "./channel.ts";
import { stepped } from "./steps.ts";

/** What tells the worker built beside this from any other. */
declare const __ADROIT_WORKER__: string;

/** What the worker kept a posted form under, when this document stands in for its answer. */
const kept = document.currentScript?.dataset.kept;

async function worker(): Promise<ServiceWorker> {
  const workers: ServiceWorkerContainer | undefined = navigator.serviceWorker;
  if (!workers) throw new Error("this browser runs no worker for the page");
  const registration = await workers.register(
    // Another build's worker has another address, or the one that runs would go on beside new scripts.
    `${FRAME_PATH}worker.js?${__ADROIT_WORKER__}`,
    { scope: "/" },
  );
  const coming = registration.installing ?? registration.waiting;
  if (registration.active && !coming) return registration.active;
  const made = coming ?? registration.active;
  if (!made) throw new Error("the page's worker does not start");
  const retire: Retire = { adroit: "retire" };
  if (registration.active !== made) registration.active?.postMessage(retire);
  await new Promise<void>((resolve, reject) => {
    const look = () => {
      if (made.state === "activated") resolve();
      else if (made.state === "redundant") reject(new Error("the page's worker does not start"));
    };
    made.addEventListener("statechange", look);
    look();
  });
  return made;
}

async function open(): Promise<void> {
  const first = location.pathname === `${FRAME_PATH}index.html`;
  const next = new URL(
    first ? location.origin + decodeURIComponent(location.hash.slice(1)) : location.href,
  );
  if (next.origin !== location.origin) throw new Error("it is no address of a page here");
  const address = next.href.replace(/#.*/, "");
  const running = await worker();
  const channel = new MessageChannel();
  const hello: Hello = { adroit: "channel", stepped: stepped() };
  top?.postMessage(hello, "*", [channel.port2]);
  const mine: Mine = {
    adroit: "mine",
    next: address,
    ...(kept === undefined ? {} : { kept: Number(kept) }),
  };
  const told = new MessageChannel();
  await new Promise((resolve) => {
    told.port1.onmessage = resolve;
    running.postMessage(mine, [channel.port1, told.port2]);
  });
  if (first) location.replace(next.href);
  // Asked for again as it was, a posted form would be posted twice.
  else if (kept !== undefined) location.replace(address);
  else location.reload();
}

open().catch((error: unknown) => {
  const hello: Hello = {
    adroit: "failed",
    reason: error instanceof Error ? error.message : String(error),
  };
  top?.postMessage(hello, "*");
});
