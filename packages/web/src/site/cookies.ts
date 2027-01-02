// The cookies of what one machine serves to itself. A frame's origin is not
// the site's, so the browser keeps none of them: the window does, while open.
// As in a browser, every port of a host shares them.

interface Cookie {
  name: string;
  value: string;
  host: string;
  path: string;
  scripted: boolean;
  expires: number;
}

const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const under = (path: string, cookie: string) =>
  path === cookie || path.startsWith(cookie.endsWith("/") ? cookie : `${cookie}/`);

export class Cookies {
  #kept: Cookie[] = [];
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Keeps what `written`, a `Set-Cookie` of the answer at `url`, sets; `script` when a script wrote it. */
  set(written: string, url: string, script = false): void {
    const at = new URL(url);
    const [pair = "", ...told] = written.split(";");
    const cut = pair.indexOf("=");
    const name = pair.slice(0, Math.max(cut, 0)).trim();
    const value = pair.slice(cut + 1).trim();
    if (!name && !value) return;
    const attributes = new Map(
      told.map((one) => {
        const [key = "", ...rest] = one.split("=");
        return [key.trim().toLowerCase(), rest.join("=").trim()];
      }),
    );
    if (script && attributes.has("httponly")) return;
    const path = attributes.get("path");
    const age = Number(attributes.get("max-age") || Number.NaN);
    const until = Date.parse(attributes.get("expires") ?? "");
    const cookie: Cookie = {
      name,
      value,
      host: at.hostname,
      path: path?.startsWith("/") ? path : folder(at.pathname),
      scripted: !attributes.has("httponly"),
      expires: !Number.isNaN(age)
        ? this.#now() + age * 1000
        : Number.isNaN(until)
          ? Number.POSITIVE_INFINITY
          : until,
    };
    const same = (one: Cookie) =>
      one.name === name && one.host === cookie.host && one.path === cookie.path;
    if (script && this.#kept.some((one) => same(one) && !one.scripted)) return;
    this.#kept = this.#kept.filter((one) => !same(one));
    if (cookie.expires > this.#now()) this.#kept.push(cookie);
  }

  /** What a request for `url` is sent. */
  sent(url: string): string {
    return this.#of(url, () => true);
  }

  /** What a script of the document at `url` sees. */
  seen(url: string): string {
    return this.#of(url, (one) => one.scripted);
  }

  #of(url: string, wanted: (one: Cookie) => boolean): string {
    const { hostname, pathname } = new URL(url);
    return this.#kept
      .filter(
        (one) =>
          one.host === hostname &&
          one.expires > this.#now() &&
          under(pathname, one.path) &&
          wanted(one),
      )
      .sort((a, b) => b.path.length - a.path.length)
      .map(({ name, value }) => (name ? `${name}=${value}` : value))
      .join("; ");
  }
}
