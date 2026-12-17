import { element } from "./dom.ts";
import { pairingPage, type AskPairing } from "./settings-pairing.ts";
import "./pairing-notices.css";

/** A request asks for review, never permission to enrol its device. */
export function pairingNotices(machine: string, ask: AskPairing, active: () => boolean) {
  const label = element("span");
  const review = element("button", { type: "button", className: "button" }, "Review pairing");
  const banner = element(
    "div",
    { className: "pairing-notice", role: "status", hidden: true },
    label,
    review,
  );
  const body = element("div", { className: "pairing-review-body" });
  const done = element("button", { type: "button", className: "button" }, "Close");
  const dialog = element(
    "dialog",
    { className: "pairing-review", ariaLabel: `Pair devices with ${machine}` },
    element("header", {}, element("h2", {}, `Pair devices with ${machine}`), done),
    body,
  );
  const wrapper = element("section", { className: "pairing-notices" }, banner, dialog);
  let closed = false;
  let polling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController();
  review.addEventListener("click", () => {
    body.replaceChildren(pairingPage(machine, ask));
    dialog.showModal();
  });
  done.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    body.replaceChildren();
    void poll();
  });
  async function poll() {
    if (closed || polling) return;
    if (timer) clearTimeout(timer);
    polling = true;
    try {
      if (!active()) {
        banner.hidden = true;
        return;
      }
      const reply = await ask({ op: "status" });
      if (closed || !active()) return;
      if (reply.op !== "status") {
        banner.hidden = true;
        return;
      }
      const devices = reply.open ? reply.requests : reply.attempts;
      banner.hidden = devices.length === 0;
      label.textContent =
        devices.length === 1
          ? `${devices[0]?.name} wants to pair with ${machine}.${reply.open ? " Enter its code to approve." : " Allow pairing to continue."}`
          : `${devices.length} devices want to pair with ${machine}.${reply.open ? " Review their codes." : " Allow pairing to continue."}`;
    } catch {
      banner.hidden = true;
    } finally {
      polling = false;
      if (!closed) timer = setTimeout(() => void poll(), 2000);
    }
  }
  window.addEventListener("focus", () => void poll(), { signal: lifetime.signal });
  document.addEventListener("visibilitychange", () => void poll(), { signal: lifetime.signal });
  queueMicrotask(() => void poll());
  return {
    element: wrapper,
    close() {
      closed = true;
      lifetime.abort();
      if (timer) clearTimeout(timer);
      if (dialog.open) dialog.close();
      body.replaceChildren();
      wrapper.remove();
    },
  };
}
