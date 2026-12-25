import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { pairScreen } from "../src/pair-screen.ts";
import { pairingNotices } from "../src/pairing-notices.ts";
import type { AskPairing } from "../src/settings-pairing.ts";
import { fakeConversation } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Pairing" };
export default meta;
export const Closed: StoryObj = { render: () => pairScreen("123-456", "closed") };
export const Queued: StoryObj = { render: () => pairScreen("123-456", "queued") };
let cleanup = () => {};
export const ConnectedWindow: StoryObj = {
  beforeEach: () => () => cleanup(),
  render: () => {
    cleanup();
    const frame = framed({ shown: "s-wait" });
    inWindow(frame, SHOWN, "Fix the expired login token", (pane) => {
      const chat = document.createElement("adroit-chat");
      chat.connection = fakeConversation();
      pane.center.append(chat);
      return { close: () => chat.remove() };
    });
    const device = { id: 1, name: "iPhone", client: "test-phone-key" };
    let open = false;
    let paired = false;
    const counts = { open: 0, approve: 0 };
    const state = () => {
      frame.element.dataset.pairCalls = JSON.stringify(counts);
    };
    state();
    const ask: AskPairing = async (request) => {
      switch (request.op) {
        case "status":
          return {
            op: "status",
            open,
            requests: open && !paired ? [device] : [],
            attempts: !open && !paired ? [device] : [],
          };
        case "peers":
          return { op: "peers", peers: paired ? [device] : [] };
        case "open":
          counts.open++;
          open = true;
          state();
          return { op: "done" };
        case "close":
          open = false;
          return { op: "done" };
        case "approve":
          counts.approve++;
          state();
          if (request.code !== "123-456")
            return { op: "refused", reason: "the codes did not match" };
          paired = true;
          open = false;
          return { op: "paired", client: device.client };
        case "reject":
          paired = true;
          return { op: "done" };
        default:
          return { op: "done" };
      }
    };
    const notices = pairingNotices("MacBook Pro", ask, () => true);
    frame.element.insertBefore(notices.element, frame.element.children[1] ?? null);
    cleanup = () => notices.close();
    return frame.element;
  },
};
