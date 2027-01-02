// Checks web page tabs in a real browser: a page that answers on this
// computer's loopback alone, shown over the link by the built server.
import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import {
  request as ask,
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createTls } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type BrowserContext, chromium, type Frame, type Page } from "playwright";

async function listening(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listening(server);
  await new Promise((done) => server.close(done));
  return port;
}

const html = (title: string, body: string) =>
  `<!doctype html><meta charset=utf-8><title>${title}</title>${body}`;

const FRONT = html(
  "Front",
  `<link rel=stylesheet href="/look.css">
<h1>Front</h1>
<a id=next href="next?q=1#part">next</a>
<a id=apart href="/apart" target=_blank>apart</a>
<a id=up href="/up" target=_top>up</a>
<a id=led href="/led">led</a>
<a id=file href="/file.csv">file</a>
<a id=round href="/round">round</a>
<a id=export href="/export">export</a>
<form method=post action="/told-of"><button id=comment>send</button></form>
<form method=post action="/posted"><input name=word value="h&eacute; 1"><button id=send>send</button></form>
<form method=post action="/posted" enctype="multipart/form-data"><input type=file name=file><button id=sendfile>send</button></form>
<img id=picture src="/picture.svg">
<script src="http://localhost:OTHER/lent.js"></script>
<script src="/script.js"></script>`,
);

const SCRIPT = `
document.cookie = "typed=1";
const told = window.told = { scripted: true };
const answer = async (name, run) => {
  try { told[name] = await run(); } catch (error) { told[name] = "refused " + error.name; }
};
const text = (url, init) => fetch(url, init).then((reply) => reply.text());
window.ready = Promise.all([
  answer("fetched", () => text("/told")),
  answer("sent", () => text("/told", { method: "PUT", body: "a body" })),
  answer("asked", () => new Promise((done, fail) => {
    const one = new XMLHttpRequest();
    one.open("GET", "/told"); one.onload = () => done(one.responseText); one.onerror = fail; one.send();
  })),
  answer("echoed", () => new Promise((done, fail) => {
    const one = new WebSocket("ws://" + location.host + "/socket");
    one.onopen = () => one.send("h\\u00e9"); one.onmessage = ({ data }) => { done(data); one.close(); }; one.onerror = fail;
  })),
  answer("streamed", () => new Promise((done, fail) => {
    const one = new EventSource("/events");
    one.onmessage = ({ data }) => { done(data); one.close(); }; one.onerror = fail;
  })),
  answer("shared", () => text("http://localhost:OTHER/shared")),
  answer("lent", () => lent),
  answer("unshared", () => text("http://localhost:OTHER/unshared")),
  answer("parent", () => parent.document.title),
  answer("top", () => top.localStorage.length),
  answer("kept", () => Object.keys(localStorage).join()),
  answer("popup", () => { open("/popup"); return "asked"; }),
  answer("leading", () => { top.location.href = "/up"; return "led"; }),
]);
`;

/** Echoes one text message, by the WebSocket protocol's framing of short ones. */
function echoes(server: Server): void {
  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on("data", (frame: Buffer) => {
      if (((frame[0] ?? 0) & 15) !== 1) return void socket.end();
      const length = (frame[1] ?? 0) & 127;
      const mask = frame.subarray(2, 6);
      const said = frame.subarray(6, 6 + length).map((byte, at) => byte ^ (mask[at % 4] ?? 0));
      socket.write(Buffer.concat([Buffer.from([0x81, length]), said]));
    });
    socket.on("error", () => {});
  });
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of request) pieces.push(Buffer.from(piece));
  return Buffer.concat(pieces).toString();
}

const asked: string[] = [];
let other = 0;
const site: RequestListener = async (request: IncomingMessage, response: ServerResponse) => {
  const { method, url = "/", headers } = request;
  asked.push(`${method} ${url}`);
  const shows = (title: string, body = "") => {
    response.setHeader("content-type", "text/html");
    response.end(html(title, `<h1>${title}</h1>${body}`));
  };
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("content-security-policy", "frame-ancestors 'none'; script-src 'self'");
  if (url === "/") {
    response.setHeader("content-type", "text/html");
    response.setHeader("set-cookie", "given=2; HttpOnly");
    response.end(FRONT.replaceAll("OTHER", String(other)));
  } else if (url === "/script.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(SCRIPT.replaceAll("OTHER", String(other)));
  } else if (url === "/look.css") {
    response.setHeader("content-type", "text/css");
    response.end("h1 { color: rgb(1, 2, 3) }");
  } else if (url === "/picture.svg") {
    response.setHeader("content-type", "image/svg+xml");
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="5"/>');
  } else if (url === "/told")
    response.end(JSON.stringify([method, headers.host, headers.cookie, await bodyOf(request)]));
  else if (url === "/events") {
    response.setHeader("content-type", "text/event-stream");
    response.write("data: one\n\n");
  } else if (url === "/file.csv") {
    response.setHeader("content-type", "text/csv");
    response.setHeader("content-disposition", "attachment; filename=saved.csv");
    response.end("a,b");
  } else if (url === "/led") {
    response.writeHead(302, { location: "/next?q=led" });
    response.end();
  } else if (url === "/export") {
    response.writeHead(302, { location: "/file.csv" });
    response.end();
  } else if (url === "/away") {
    response.writeHead(302, { location: `http://localhost:${other}/lent.js` });
    response.end();
  } else if (url === "/holds") {
    shows("Holds", '<iframe src="/away"></iframe>');
  } else if (url === "/starts") {
    shows("Starts", '<meta http-equiv="refresh" content="0;url=/export">');
  } else if (url === "/embeds") {
    shows("Embeds", '<iframe src="/embedded"></iframe>');
  } else if (url === "/embedded") {
    shows("Embedded", '<a id=outside href="https://outside.test/">outside</a>');
  } else if (url === "/round") {
    response.writeHead(302, { location: "/round" });
    response.end();
  } else if (url === "/told-of" && method === "POST") {
    response.writeHead(303, { location: "/told-of#part" });
    response.end();
  } else if (url === "/posted") {
    const body = await bodyOf(request);
    shows("Posted", `<pre>${body.replaceAll("<", "&lt;")}</pre>`);
  } else shows(url.slice(1));
};
const second: RequestListener = ({ url }, response) => {
  if (url === "/shared") response.setHeader("access-control-allow-origin", "*");
  if (url === "/lent.js") response.setHeader("content-type", "text/javascript");
  response.end(url === "/lent.js" ? "var lent = 'from the other port';" : `second ${url}`);
};

const front = createServer((request, response) => void site(request, response));
echoes(front);
const behind = createServer(second);
const port = await listening(front);
other = await listening(behind);
const [web, frames] = [await freePort(), await freePort()];
const at = `http://localhost:${port}`;

/** The name a browser on another device has for this computer, known to this browser alone. */
const ELSEWHERE = "elsewhere.test";
const folder = await mkdtemp(join(tmpdir(), "adroit-web-pages-"));
/** Where the stand-in for `tailscale` is, with the files it answers with. */
const standIn = join(folder, "tailscale-stand-in");
await mkdir(standIn);
const env: NodeJS.ProcessEnv = {
  PATH: `${folder}:/usr/bin:/bin`,
  HOME: folder,
  // No other, which would be this computer's own.
  ADROIT_TAILSCALE: join(standIn, "tailscale"),
};
for (const [name, under] of [
  ["XDG_STATE_HOME", "state"],
  ["XDG_CONFIG_HOME", "config"],
  ["XDG_DATA_HOME", "data"],
  ["XDG_RUNTIME_DIR", "run"],
] as const) {
  env[name] = join(folder, under);
  await mkdir(join(folder, under), { mode: 0o700 });
}
await mkdir(join(folder, "config/adroit"));
await writeFile(join(folder, "config/adroit/settings.toml"), "[link]\nannounce = false\n");
// `adroit open` starts the system's browser, which these stand in for.
for (const name of ["open", "xdg-open"]) {
  await writeFile(
    join(folder, name),
    `#!/bin/sh\nfor url; do :; done\nprintf %s "$url" > ${folder}/url\n`,
  );
  await chmod(join(folder, name), 0o755);
}
/** What the stand-in for `tailscale` answers with: whether the tailnet has HTTPS is for the check to say. */
const tailnet = (domains: string[] | null) =>
  writeFile(
    join(standIn, "status"),
    JSON.stringify({
      BackendState: "Running",
      CertDomains: domains,
      Self: { DNSName: `${ELSEWHERE}.` },
    }),
  );

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const program = resolve("target/debug/adroit");
const until = async <T>(what: string, find: () => Promise<T | undefined>): Promise<T> => {
  for (const end = Date.now() + 15_000; Date.now() < end; ) {
    const found = await find().catch(() => undefined);
    if (found !== undefined) return found;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`waited in vain for ${what}`);
};

async function paired(context: BrowserContext, home = `http://127.0.0.1:${web}/`): Promise<Page> {
  await rm(join(folder, "url"), { force: true });
  const opening = execFile(program, ["open", "--page", home], { env });
  const url = await until("the address to pair at", async () => {
    const text = await readFile(join(folder, "url"), "utf8");
    return text || undefined;
  });
  const page = await context.newPage();
  page.on("console", (said) => process.env.VERBOSE && console.log("  page:", said.text()));
  page.on("pageerror", (error) => console.log("  page error:", error.message));
  page.setDefaultTimeout(15_000);
  await page.goto(url.startsWith("/") ? pathToFileURL(url).href : url);
  await new Promise((done) => opening.once("exit", done));
  await page.locator(".content-tab").first().waitFor({ state: "attached" });
  return page;
}

async function opens(page: Page, address: string): Promise<void> {
  await page.keyboard.press(
    (await page.evaluate(() => /Mac/.test(navigator.userAgent))) ? "Meta+p" : "Control+Shift+p",
  );
  await page.locator("dialog[open] input").fill(address);
  await page
    .locator("dialog[open]")
    .getByText(/^Open localhost/)
    .first()
    .click();
}

/** The frame that shows `path`, found without running a script in it, which would count as a press. */
const shownAt = (page: Page, path: string): Promise<Frame> =>
  until(`a page at ${path}`, async () => {
    for (const frame of page.frames()) {
      if (frame.parentFrame() !== page.mainFrame()) continue;
      const { pathname, search } = new URL(frame.url());
      if (pathname + search !== path) continue;
      await frame.waitForLoadState("load");
      return frame;
    }
    return undefined;
  });
const address = (page: Page) => page.locator(".web-page-address:visible").inputValue();

let server: ChildProcess | undefined;
await symlink(resolve("crates/server/tests/fixtures/tailscale"), join(standIn, "tailscale"));
await writeFile(join(standIn, "host"), ELSEWHERE);
await writeFile(join(standIn, "config"), "null");
await tailnet(null);
const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
await promisify(execFile)("openssl", [
  ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${ELSEWHERE}`],
  ...["-keyout", key, "-out", cert],
]);
/** Stands in front of `port` over HTTPS, as `tailscale serve` does. */
async function proxy(port: number): Promise<Server> {
  const server = createTls({ key: await readFile(key), cert: await readFile(cert) });
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const { method, url, headers } = request;
    const onward = ask({ host: "127.0.0.1", port, method, path: url, headers }, (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    });
    onward.on("error", () => response.destroy());
    request.pipe(onward);
  });
  server.on("upgrade", ({ url, rawHeaders }, socket) => {
    const onward = connect(port, "127.0.0.1", () => {
      const lines = rawHeaders.map((one: string, at: number) => one + (at % 2 ? "\r\n" : ": "));
      onward.write(`GET ${url} HTTP/1.1\r\n${lines.join("")}\r\n`);
      onward.pipe(socket).pipe(onward);
    });
    for (const one of [onward, socket]) one.on("error", () => one.destroy());
  });
  return server;
}
const pageProxy = await proxy(web);
const framesProxy = await proxy(frames);
const framesAt = await freePort();
const browser = await chromium.launch({
  args: [
    `--host-resolver-rules=MAP ${ELSEWHERE}:443 127.0.0.1:${await listening(pageProxy)}, MAP ${ELSEWHERE}:8443 127.0.0.1:${framesAt}`,
    "--ignore-certificate-errors",
  ],
});
try {
  server = spawn(
    program,
    [
      ...["serve", "--no-listen", "--page", "packages/web/dist"],
      ...["--listen-web", `127.0.0.1:${web}`, "--listen-sites", `127.0.0.1:${frames}`],
    ],
    { env, stdio: process.env.VERBOSE ? "inherit" : "ignore" },
  );
  await until("the server", () =>
    fetch(`http://127.0.0.1:${web}/`).then(({ ok }) => ok || undefined),
  );
  const context = await browser.newContext();
  const page = await paired(context);
  await opens(page, `localhost:${port}`);
  const frame = await shownAt(page, "/");
  await frame.evaluate("window.ready");
  const told = await frame.evaluate("window.told");
  const host = `localhost:${port}`;
  const cookies = "given=2; typed=1";
  assert.deepEqual(told, {
    scripted: true,
    fetched: JSON.stringify(["GET", host, cookies, ""]),
    asked: JSON.stringify(["GET", host, cookies, ""]),
    sent: JSON.stringify(["PUT", host, cookies, "a body"]),
    echoed: "hé",
    streamed: "one",
    shared: "second /shared",
    lent: "from the other port",
    unshared: "refused TypeError",
    parent: "refused SecurityError",
    top: "refused SecurityError",
    popup: "asked",
    leading: "refused SecurityError",
    kept: "",
  });
  assert.equal(await address(page), `${at}/`);
  assert.equal(
    await frame.evaluate(
      () => getComputedStyle(document.querySelector("h1") ?? document.body).color,
    ),
    "rgb(1, 2, 3)",
  );
  assert.equal(await frame.evaluate("document.querySelector('#picture').naturalWidth"), 7);
  const tab = (name: string) => page.locator(".content-tab").filter({ hasText: name });
  await tab("Front").waitFor();

  const again = async (path: string) => {
    await page.locator(".web-page-address:visible").fill(path);
    await page.keyboard.press("Enter");
    return shownAt(page, new URL(path).pathname);
  };
  const addressed = (wanted: string) =>
    until(`the address ${wanted}`, async () => (await address(page)) === wanted || undefined);
  const step = (name: string) =>
    page.locator(".web-page-bar:visible").getByRole("button", { name }).click();

  await frame.locator("#next").click();
  await shownAt(page, "/next?q=1");
  await addressed(`${at}/next?q=1#part`);
  await step("Back");
  let now = await shownAt(page, "/");
  await addressed(`${at}/`);
  await step("Forward");
  await shownAt(page, "/next?q=1");

  now = await again(`${at}/`);
  await now.evaluate(() => history.pushState(null, "", "/pushed"));
  await addressed(`${at}/pushed`);

  now = await again(`${at}/`);
  await now.evaluate("window.stays = true");
  const saving = page.waitForEvent("download");
  await now.locator("#file").click();
  assert.equal(await readFile(await (await saving).path(), "utf8"), "a,b");
  assert.equal(await now.evaluate("window.stays"), true);
  await page.locator(".web-page:not(.loading) .web-page-address:visible").waitFor();
  await addressed(`${at}/`);

  // Time and again, as a browser is slower to take a file over at some times than at others.
  for (let saved = 0; saved < 6; saved++) {
    now = await again(`${at}/`);
    const exporting = page.waitForEvent("download");
    await now.locator("#export").click();
    assert.equal(await readFile(await (await exporting).path(), "utf8"), "a,b");
  }
  await until("the page that led to a file again", async () => {
    const shown = await shownAt(page, "/");
    return (await shown.locator("h1").textContent()) === "Front" || undefined;
  });
  await addressed(`${at}/`);

  // What a frame inside the page goes on to is not where the tab goes.
  now = await again(`${at}/holds`);
  await until("the frame inside to lead on", async () => asked.includes("GET /away") || undefined);
  await new Promise((done) => setTimeout(done, 500));
  await addressed(`${at}/holds`);
  assert.equal(await now.locator("h1").textContent(), "Holds");

  // One that saves a file by itself is not brought back over and over.
  asked.length = 0;
  await page.locator(".web-page-address:visible").fill(`${at}/starts`);
  await page.keyboard.press("Enter");
  await page.locator(".web-page-note:visible").getByText("a file to save by itself").waitFor();
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(asked.filter((one) => one === "GET /export").length, 2);

  now = await again(`${at}/embeds`);
  const outside = context.waitForEvent("page");
  await now.frameLocator("iframe").locator("#outside").click();
  await (await outside).close();
  await addressed(`${at}/embeds`);

  now = await again(`${at}/`);
  await now.locator("#led").click();
  await shownAt(page, "/next?q=led");
  await step("Back");
  await shownAt(page, "/");
  await addressed(`${at}/`);

  now = await again(`${at}/`);
  await now.locator("#comment").click();
  await addressed(`${at}/told-of#part`);
  now = await shownAt(page, "/told-of");
  assert.equal(await now.locator("h1").textContent(), "told-of");

  now = await again(`${at}/`);
  await now.locator("#round").click();
  await page.locator(".web-page-note:visible").getByText("it leads on and on").waitFor();
  await again(`${at}/`);

  // A page is left many times over, and what it had open with it.
  const fresh = () =>
    until("the page loaded anew", async () => {
      const shown = await shownAt(page, "/");
      return (await shown.evaluate("!window.left && window.ready.then(() => true)"))
        ? shown
        : undefined;
    });
  for (let left = 0; left < 30; left++) {
    now = await fresh();
    await now.evaluate(
      `window.left = new EventSource('/events'); fetch('/events');
      new WebSocket('ws://' + location.host + '/socket'); void setTimeout(() => location.reload(), 50)`,
    );
  }
  now = await fresh();
  assert.match(String(await now.evaluate("fetch('/told').then((reply) => reply.text())")), /GET/);

  // What the page says of itself leads the window nowhere.
  await now.evaluate(() => {
    for (const url of ["javascript:parent.taken=1", "https://bank.example/"]) {
      const { port1, port2 } = new MessageChannel();
      top?.postMessage({ adroit: "channel" }, "*", [port2]);
      port1.postMessage({ kind: "at", url, loading: false, how: "pushes" });
    }
  });
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(await address(page), `${at}/`);

  now = await again(`${at}/`);
  await now.locator("#send").click();
  now = await shownAt(page, "/posted");
  assert.equal(await now.locator("pre").textContent(), "word=h%C3%A9+1");

  now = await again(`${at}/`);
  await now
    .locator("[type=file]")
    .setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("in a file") });
  await now.locator("#sendfile").click();
  now = await shownAt(page, "/posted");
  assert.match((await now.locator("pre").textContent()) ?? "", /filename="a.txt".*in a file/s);

  now = await again(`${at}/`);
  await now.locator("#up").click();
  await shownAt(page, "/up");
  assert.equal(new URL(page.url()).port, String(web), "a site leads its own frame alone");

  now = await again(`${at}/`);
  await now.locator("#apart").click();
  await tab("apart").waitFor();
  await shownAt(page, "/apart");
  assert.equal(await tab("Front").count(), 1);
  assert.ok(!asked.includes("GET /popup"), "a page opens no tab that nobody pressed for");

  const nobody = await freePort();
  await page.locator(".web-page-address:visible").fill(`localhost:${nobody}`);
  await page.keyboard.press("Enter");
  const note = page.locator(".web-page-note:visible");
  await note.waitFor();
  const late = createServer((_, response) => response.end("came late"));
  late.listen(nobody, "127.0.0.1");
  await note.getByRole("button", { name: "Try again" }).click();
  await until("the page that came late", async () => {
    for (const one of page.frames())
      if ((await one.textContent("body")) === "came late") return true;
    return undefined;
  });
  // A document no script of Adroit's is in tells nothing itself.
  await page.locator(".web-page:not(.loading) .web-page-address:visible").waitFor();
  await addressed(`http://localhost:${nobody}/`);
  assert.equal(await note.count(), 0);
  late.close();

  // The worker ends when it idles, and the page goes on with a new one.
  const first = await again(`${at}/`);
  const worker = context.serviceWorkers().find((one) => one.url().includes(`:${frames}/`));
  assert(worker, "a worker answers the frames");
  const devtools = await context.newCDPSession(page);
  await devtools.send("ServiceWorker.enable");
  await devtools.send("ServiceWorker.stopAllWorkers");
  assert.match(String(await first.evaluate("fetch('/told').then((reply) => reply.text())")), /GET/);

  await page.reload();
  await shownAt(page, "/");

  const elsewhere = await paired(await browser.newContext(PHONE), `https://${ELSEWHERE}/`);
  await opens(elsewhere, `localhost:${port}`);
  const setup = elsewhere.locator(".web-page-setup");
  const turnOn = setup.getByRole("button", { name: "Turn on" });
  await setup.getByText("HTTPS is not enabled").waitFor();
  await turnOn.tap();
  await setup.getByText("HTTPS is not enabled").waitFor();
  await turnOn.waitFor();
  const wide = () => elsewhere.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(await wide(), false);
  await mkdir("dist/shots", { recursive: true });
  await elsewhere.screenshot({ path: "dist/shots/web-page-setup.png" });

  await tailnet([ELSEWHERE]);
  await turnOn.tap();
  await setup.getByText("does not answer this one yet").waitFor();
  await elsewhere.screenshot({ path: "dist/shots/web-page-turned-on.png" });
  const served = () => readFile(join(standIn, "log"), "utf8");
  assert.equal(await served(), `serve --bg --https=8443 http://127.0.0.1:${frames}\n`);

  await new Promise<void>((done) => framesProxy.listen(framesAt, "127.0.0.1", done));
  await setup.getByRole("button", { name: "Try again" }).tap();
  const held = await shownAt(elsewhere, "/");
  await held.evaluate("window.ready");
  assert.deepEqual(await held.evaluate("window.told"), told);
  await elsewhere.screenshot({ path: "dist/shots/web-page-phone.png" });
  await held.locator("#next").tap();
  await shownAt(elsewhere, "/next?q=1");
  assert.equal(await wide(), false);

  await elsewhere.evaluate(() => {
    location.hash = "#/settings/general";
  });
  const access = elsewhere.getByRole("switch", { name: "Web pages in browsers on other devices" });
  const row = elsewhere.locator(".settings-row").filter({ has: access });
  await row.getByText(`On at https://${ELSEWHERE}:8443`).waitFor();
  assert.equal(await access.isChecked(), true);
  assert.equal(await wide(), false);
  await row.scrollIntoViewIfNeeded();
  await elsewhere.screenshot({ path: "dist/shots/web-page-setting-phone.png" });
  await access.tap();
  await until("it turned off", async () =>
    !(await access.isChecked()) && (await access.isEnabled()) ? true : undefined,
  );
  assert.ok((await served()).endsWith("serve --https=8443 --set-path=/ off\n"));
  const comeBack = () => elsewhere.evaluate(() => dispatchEvent(new Event("focus")));
  // What a try was refused for stays told, and what the next look finds mended does not.
  await writeFile(join(standIn, "refuses"), "Access denied: serve config denied\n");
  await access.tap();
  await row.getByText("sudo tailscale set --operator=").waitFor();
  await comeBack();
  await new Promise((done) => setTimeout(done, 500));
  await row.getByText("sudo tailscale set --operator=").waitFor();
  await rm(join(standIn, "refuses"));
  await writeFile(join(standIn, "down"), "failed to connect to local tailscaled\n");
  await access.tap();
  await row.getByText("not running").waitFor();
  await rm(join(standIn, "down"));
  await comeBack();
  await row.getByText("not running").waitFor({ state: "detached" });
  // What changes outside Adroit shows once the window is come back to.
  await writeFile(
    join(standIn, "config"),
    JSON.stringify({
      TCP: { "8443": { HTTPS: true } },
      Web: {
        [`${ELSEWHERE}:8443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${frames}` } } },
      },
    }),
  );
  await comeBack();
  await row.getByText("set up outside Adroit").waitFor();
  assert.deepEqual([await access.isChecked(), await access.isDisabled()], [true, true]);
  await row.scrollIntoViewIfNeeded();
  await elsewhere.screenshot({ path: "dist/shots/web-page-setting-by-hand.png" });

  await page.screenshot({ path: "dist/shots/web-page.png" });
  assert.ok(asked.includes("GET /apart"));
  console.log("A page on loopback shows in a tab, at an origin that reaches nothing of Adroit's");
} finally {
  await browser.close();
  server?.kill();
  for (const one of [front, behind, pageProxy, framesProxy]) {
    one.closeAllConnections();
    one.close();
  }
  await rm(folder, { recursive: true, force: true });
}
