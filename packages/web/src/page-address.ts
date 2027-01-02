// The addresses of web pages, as they are typed, told apart and named.

const LOCAL = /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/;

function parsed(address: string): URL | undefined {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `url` leads to what serves it on the machine it is opened on. */
export function isLocal(url: string): boolean {
  const one = parsed(url);
  return one !== undefined && LOCAL.test(one.hostname);
}

/** Whether a browser reaches `url` of a machine by itself; `here` says it runs on that machine. */
export function browserReaches(url: string, here: boolean): boolean {
  return here || !isLocal(url);
}

/** The page `typed` can only mean: a whole address, or a port of the machine's own. */
export function typedPage(typed: string): string | undefined {
  const text = typed.trim();
  if (/\s/.test(text)) return undefined;
  if (/^https?:\/\/./i.test(text)) return parsed(text)?.href;
  const [, host, rest] = /^([^/:]*|\[[^\]]*\])(:\d+(?:[/?#].*)?)$/.exec(text) ?? [];
  if (host === undefined || (host !== "" && !LOCAL.test(host))) return undefined;
  return parsed(`http://${host || "localhost"}${rest}`)?.href;
}

/** Where `typed` leads in a page's own address field, which holds nothing but addresses. */
export function pageAddress(typed: string): string | undefined {
  const text = typed.trim();
  const page = typedPage(text);
  if (page !== undefined) return page;
  const [host] = /^[^/:?#\s]+/.exec(text) ?? [];
  if (host === undefined || /\s/.test(text) || text.startsWith(`${host}:/`)) return undefined;
  if (LOCAL.test(host)) return parsed(`http://${text}`)?.href;
  return host.includes(".") ? parsed(`https://${text}`)?.href : undefined;
}

/** What a page with no title is called. */
export function pageName(url: string): string {
  const one = parsed(url);
  return one ? `${one.host}${one.pathname.replace(/\/$/, "")}` : url;
}
