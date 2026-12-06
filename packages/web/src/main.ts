// The browser page: pairs with the machine that serves it, lists its
// sessions, and shows one in adroit-chat.

import "@adroit-app/chat-ui";
import type { StartChoice } from "@adroit-app/session-start";
import "@adroit-app/session-start";
import { linkBlobs, sessionChat } from "@next-adroit/chat";
import { connect, generateCode, generateSecret, init, type Link, pair } from "@next-adroit/link";
import { type Device, loadDevice, saveDevice } from "./device.ts";
import { keepLinked } from "./linked.ts";
import { type Session, type SessionsReply, startAgents, watchSessions } from "./sessions.ts";

const app = document.getElementById("app") as HTMLElement;

/** How many times the page has moved, so a move overtaken draws nothing. */
let moves = 0;
/** What the page shows that holds a stream, given up when it moves on. */
let showing: { close(): void } | undefined;

/** Where this page's machine links browsers: the origin that served it. */
const linkUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;

async function main(): Promise<void> {
  await init();
  const device = loadDevice(localStorage) ?? (await pairDevice());
  let link: Link | undefined;
  const route = async () => {
    // Each move leaves the session shown before, and only the latest move
    // draws: one still opening when the user moves on is given up.
    const move = ++moves;
    showing?.close();
    showing = undefined;
    const current = () => move === moves;
    const id = /^#\/session\/(.+)$/.exec(location.hash)?.[1];
    if (!link) return;
    try {
      if (id) await showSession(link, decodeURIComponent(id), current);
      else await showSessions(link, current);
    } catch (error) {
      if (current()) failed(error);
    }
  };
  addEventListener("hashchange", () => void route());
  await keepLinked({
    connect: () => connect(linkUrl, device.secret, device.server),
    linked: (made) => {
      link = made;
      banner.remove();
      void route();
    },
    lost: (reason) => {
      link = undefined;
      banner.textContent = `Linking again… (${reason})`;
      document.body.prepend(banner);
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

/** Says the page is not linked, above whatever it shows meanwhile. */
const banner = element("p", { className: "banner", role: "status" });

/** Pairs a new key with the machine: the user types the code shown here on it. */
async function pairDevice(): Promise<Device> {
  const secret = generateSecret();
  const code = generateCode();
  app.className = "";
  app.replaceChildren(
    heading("Pair this browser"),
    paragraph("On the machine, run the command below and type this code:"),
    element("p", { className: "code" }, code),
    element("pre", {}, "adroit-next pair"),
  );
  const name = navigator.userAgent.includes("iPhone") ? "iPhone" : "browser";
  let server: string;
  for (;;) {
    try {
      server = await pair(linkUrl, secret, name, code);
      break;
    } catch (error) {
      // The user may open the page before pairing on the machine; the code
      // stays up and the page asks again until they do.
      if (!String(error).includes("not accepting pairing")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  const device = { secret, server };
  saveDevice(localStorage, device);
  return device;
}

async function showSessions(link: Link, current: () => boolean): Promise<void> {
  const agents = await link.ask<SessionsReply>("sessions", { op: "agents" });
  if (!current()) return;
  const start = document.createElement("adroit-session-start");
  start.agents = startAgents(agents.op === "agents" ? agents.agents : []);
  start.defaults = { agent: start.agents[0]?.id ?? null };
  start.addEventListener("start", (event) => {
    const { agent, cwd } = (event as CustomEvent<StartChoice>).detail;
    start.starting = true;
    start.problem = null;
    void (async () => {
      const started = await link.ask<SessionsReply>("sessions", { op: "start", cwd, agent });
      if (!current()) return;
      start.starting = false;
      if (started.op === "started") location.hash = `#/session/${started.session.id}`;
      else if (started.op === "refused") start.problem = started.reason;
    })().catch((error) => {
      if (current()) failed(error);
    });
  });
  const list = element("ul", {});
  const watch = watchSessions(link.open("sessions"), (sessions) => {
    list.replaceChildren(...sessions.map((session) => element("li", {}, sessionLink(session))));
  });
  showing = watch;
  void watch.ended.then((reason) => {
    if (reason !== null && current()) failed(reason);
  });
  app.className = "";
  app.replaceChildren(start, heading("Sessions"), list);
}

function sessionLink(session: Session): HTMLElement {
  const state = !session.running ? "stopped" : session.waiting ? "waiting on you" : "running";
  return element(
    "a",
    { href: `#/session/${encodeURIComponent(session.id)}` },
    `${session.cwd} — ${session.agent} `,
    element("span", { className: "muted" }, `(${state})`),
  );
}

async function showSession(link: Link, id: string, current: () => boolean): Promise<void> {
  const connection = await sessionChat(
    link.open(`session/${id}`),
    linkBlobs(() => link.open("blob"), id),
  );
  if (!current()) {
    connection.close();
    return;
  }
  showing = connection;
  const chat = document.createElement("adroit-chat");
  chat.connection = connection;
  app.className = "chat";
  app.replaceChildren(element("nav", {}, element("a", { href: "#/" }, "← Sessions")), chat);
  await chat.updateComplete;
  chat.focusInput();
}

function show(message: string): void {
  app.className = "";
  app.replaceChildren(paragraph(message));
}

function failed(error: unknown): void {
  show(`Something went wrong: ${error instanceof Error ? error.message : String(error)}`);
}

function heading(text: string): HTMLElement {
  return element("h1", {}, text);
}

function paragraph(text: string): HTMLElement {
  return element("p", {}, text);
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]>,
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}

main().catch(failed);
