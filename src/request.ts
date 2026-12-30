/** What goes into the check and what comes out of it. No framework is known here. */

export type HeadersIn = Record<string, string | string[] | undefined> | Iterable<[string, string]>;

/** One visit, as a framework's package describes it. */
export interface Visit<Native = any> {
  method: string;
  /** The path and query, as they were sent. */
  target: string;
  https?: boolean | undefined;
  /** The address of the connection. "" for a socket file. */
  remote: string;
  headers: HeadersIn;
  /** Where the app is mounted ("/shop"), already part of the target. */
  prefix?: string | undefined;
  /** The framework's pattern for this page ("/item/:id"), if it is known. Never the page's own address. */
  route?: string | undefined;
  /** At most that many bytes of the form, or one more. Or the fields, if somebody read it already. */
  body?: ((most: number) => Promise<Uint8Array | string | Record<string, unknown>>) | undefined;
  /** The framework's own request, for your functions. */
  native: Native;
  /** For a Content-Security-Policy that goes by them. */
  nonce?: string | undefined;
}

/** What to send instead of the page. `asking` is true when it is the check itself. */
export interface Answer {
  status: number;
  headers: [string, string][];
  body: string;
  asking: boolean;
}

/** By name in small letters. One that was sent twice is one with a comma between. */
function joinedHeaders(headers: HeadersIn): Map<string, string> {
  const found = new Map<string, string>();
  const add = (name: string, value: string) => {
    const key = name.toLowerCase();
    const before = found.get(key);
    found.set(key, before === undefined ? value : before + (key === "cookie" ? "; " : ", ") + value);
  };
  if (Symbol.iterator in headers) for (const [name, value] of headers as Iterable<[string, string]>) add(name, value);
  else for (const [name, value] of Object.entries(headers)) for (const one of [value ?? []].flat()) add(name, one);
  return found;
}

/** Read one by one, so that an odd cookie of somebody else's doesn't hide the others. */
function readCookies(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const piece of text.split(";")) {
    const equals = piece.indexOf("=");
    if (equals < 0) continue;
    const name = piece.slice(0, equals).trim();
    if (!found.has(name)) found.set(name, piece.slice(equals + 1).trim().replace(/^"|"$/g, ""));
  }
  return found;
}

/** %2E becomes a dot. What isn't written well stays as it is: decodeURIComponent would fail on it. */
export function decoded(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"));
}

/** A visit with its headers, cookies and path read. */
export class Request<Native = any> {
  readonly headers: Map<string, string>;
  readonly cookies: Map<string, string>;
  readonly path: string;
  readonly query: string;
  readonly target: string;
  readonly prefix: string;

  constructor(readonly visit: Visit<Native>) {
    this.headers = joinedHeaders(visit.headers);
    this.cookies = readCookies(this.header("cookie"));
    // "GET http://this.site/page" is how a proxy is asked, and allowed here too.
    this.target = visit.target.replace(/^https?:\/\/[^/?#]*/i, "") || "/";
    if (!this.target.startsWith("/")) this.target = `/${this.target}`;
    const [path = "", ...query] = this.target.split("?");
    this.path = decoded(path);
    this.query = query.join("?");
    this.prefix = (visit.prefix ?? "").replace(/\/+$/, "");
  }

  get method(): string {
    return this.visit.method;
  }

  header(name: string): string {
    return this.headers.get(name) ?? "";
  }

  get agent(): string {
    return this.header("user-agent");
  }
}
