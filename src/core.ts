/** Who gets the "Are you human?" page, and why.
 *
 *  It never blocks anybody: a person always gets the check, passes it once and goes on. And a check that breaks stops
 *  nobody: whatever goes wrong in here, the visitor gets the page they came for. */
import { cspWithCheck } from "./csp.js";
import { css, rules } from "./data.js";
import { type Address, isLocal, parseAddress } from "./ip.js";
import { ListsInUse } from "./lists.js";
import { matcher, Names } from "./names.js";
import { contactLink, drawPage, language, nextPath, NO_STORE, type Page } from "./page.js";
import { COOKIE, makePass, passHeader, readPass } from "./passes.js";
import { aboutProvider, type Ask, askProvider, verify } from "./provider.js";
import { type Answer, Request, type Visit } from "./request.js";
import { makeSettings, type Settings, worries } from "./settings.js";
import { Ranges } from "./spans.js";
import { Guarded, MemoryStore, type Store, StoreDown } from "./store.js";
import { type Download, download, type Say, updateIfOld, updateLists } from "./updating.js";
import { isHidden, Watcher } from "./watch.js";
import { words } from "./data.js";

export type Reason = keyof typeof rules.why;
/** The reasons, in words: { cloud: "Rented server", ... } */
export const WHY: Readonly<Record<Reason, string>> = rules.why;

const MONITORS = new RegExp(rules.monitors, "i");
const PROGRAMS = new RegExp(rules.programs, "i");
const HONEST = new RegExp(rules.honest, "i"); // bots that say so: link previews, other search engines
const SENDS_FETCH_MODE = new RegExp(rules.sends_fetch_mode);
const BIGGEST_FORM = 64 * 1024;
const OLD = 30; // days
const CSRF_COOKIES = new Set(["csrftoken", "csrf_token", "xsrf-token", "_csrf", COOKIE]);
const HERE = new Set(["", "localhost", "127.0.0.1", "[::1]"]);

/** To be replaced in tests. */
export interface Parts {
  clock?: () => number;
  ask?: Ask;
  download?: Download;
}

interface Found {
  reason: Reason | "";
  address?: Address;
}

/** new ScraperCheck({ siteKey, secretKey, listsFile }): one for a site, made when it starts.
 *
 *  check(visit) gives the Answer to send instead of the page, or null for "go on". */
export class ScraperCheck<Native = any> {
  readonly settings: Settings<Native>;
  readonly lists: ListsInUse;
  readonly names: Names;
  readonly store: Store;
  readonly watcher: Watcher;
  readonly #clock: () => number;
  readonly #ask: Ask;
  readonly #download: Download;
  readonly #allowed: Ranges;
  readonly #asked: Ranges;
  readonly #proxies: Ranges;
  readonly #askNames: (agent: string) => boolean;
  readonly #allowNames: (agent: string) => boolean;
  readonly #skip: string[];
  readonly #contactPath: string;
  readonly #told = new Set<string>();

  constructor(settings: Partial<Settings<Native>>, { clock = () => Date.now() / 1000, ask = askProvider, download: get = download }: Parts = {}) {
    const s = (this.settings = makeSettings(settings));
    this.#clock = clock;
    this.#ask = ask;
    this.#download = get;
    this.store = s.store ?? new MemoryStore({ clock });
    this.watcher = new Watcher(s, new Guarded(this.store, (text) => s.log.error(text)), clock);
    this.names = new Names(s.updateNames ? s.listsFile : "");
    this.lists = new ListsInUse(s.listsFile, (built) => this.#ifOld(built));
    this.#allowed = Ranges.of(s.allowIps);
    this.#asked = Ranges.of(s.askIps);
    this.#proxies = Ranges.of(s.trustedProxies);
    this.#askNames = matcher(s.askNames);
    this.#allowNames = matcher(s.allowNames);
    this.#skip = [...rules.not_pages, ...s.exemptPaths, ...s.staticPaths];
    this.#contactPath = s.contact.split(/[?#]/, 1)[0] ?? "";
    for (const worry of worries(s)) s.log.warn(`scraper-check: ${worry}`);
  }

  async check(visit: Visit<Native>): Promise<Answer | null> {
    let own = false;
    try {
      const request = new Request(visit);
      own = this.#isOwnPage(request);
      if (own) return await this.#human(request);
      const found = await this.#look(request);
      if (!found.reason) return null;
      const signedIn = Boolean(await this.settings.signedIn?.(visit.native));
      return await this.#settle(request, found, signedIn);
    } catch (error) {
      if (!(error instanceof StoreDown)) this.settings.log.error("scraper-check failed, so this visitor wasn't asked", error);
      // The check's own address has no page behind it. Whoever is there wants to go on.
      return own ? goOn("/") : null;
    }
  }

  // ------------------------------------------------------------------ whose address is it

  #isOurs(address: Address): boolean {
    return isLocal(address) || this.#proxies.has(address);
  }

  /** The visitor's real address, or null when it can't be told for sure, and how that was found out.
   *
   *  addressHeader is read only when the connection comes from this server, a private network or a trusted proxy. Every proxy
   *  adds an entry on the right, so it is read from there, past our own proxies, to the first address that isn't ours:
   *  anything further left is only what the visitor typed.
   *
   *  When that address is Cloudflare's, the visitor is the one Cloudflare names. If it names nobody, nobody is judged: that
   *  would be judging everybody at once. No address of the connection at all is a server listening on a socket file: only
   *  this machine's own proxy gets in there. */
  #trace(request: Request): [Address | null, string] {
    const header = this.settings.addressHeader;
    let address = parseAddress(request.visit.remote);
    let how = "the connection itself";
    if (header && (!address || this.#isOurs(address))) {
      for (const entry of request.header(header.toLowerCase()).split(",").reverse()) {
        const said = parseAddress(withoutPort(entry));
        if (!said) break;
        address = said;
        how = header;
        if (!this.#isOurs(said)) break;
      }
    }
    if (!address) return [null, "no address at all"];
    if (isLocal(address)) return [address, `${how}: this server or a private network`];
    if (this.#proxies.has(address)) return [null, "one of trustedProxies, which didn't say who it is"];
    if (this.settings.behindCloudflare && this.lists.isCloudflare(address)) {
      const named = parseAddress(request.header("cf-connecting-ip"));
      if (named && !isLocal(named)) return [named, "CF-Connecting-IP, from Cloudflare"];
      if (this.#asked.has(address)) return [address, `${how}, one of Cloudflare's own in askIps`];
      return [null, "from Cloudflare, which didn't say who it is"];
    }
    return [address, how];
  }

  /** The visitor's real address as text, or null. */
  async visitor(visit: Visit<Native>): Promise<string | null> {
    await this.lists.refresh();
    return this.#trace(new Request(visit))[0]?.text ?? null;
  }

  #isHttps(request: Request): boolean {
    if (request.visit.https) return true;
    const said = request.header("x-forwarded-proto").split(",").at(-1)?.trim().toLowerCase();
    const remote = parseAddress(request.visit.remote);
    return said === "https" && (!remote || this.#isOurs(remote));
  }

  // ------------------------------------------------------------------ the rules

  /** Switched on, and the check itself can work: it has its keys and its lists. */
  async isOn(): Promise<boolean> {
    const { enabled, siteKey, secretKey } = this.settings;
    if (!enabled || !siteKey || !secretKey) return false;
    await Promise.all([this.lists.refresh(), this.names.refresh()]);
    return this.lists.ready;
  }

  /** Whether this is something no check may ever stop. For a site that has a check of its own for everybody. */
  async neverAsked(visit: Visit<Native>): Promise<boolean> {
    try {
      await this.lists.refresh();
      return typeof this.#leftAlone(new Request(visit)) === "string";
    } catch (error) {
      this.settings.log.error("scraper-check failed", error);
      return false;
    }
  }

  /** Whether this isn't a page somebody opens, or is the one for who can't do the check. */
  #isSkipped(path: string): boolean {
    return this.#skip.some((start) => path.startsWith(start)) || path === this.#contactPath || /^\/sitemap[^]*\.(?:xml|xml\.gz|txt)$/.test(path);
  }

  /** Why this is never asked, in words, or else the visitor's address. */
  #leftAlone(request: Request): string | Address {
    if (request.method !== "GET" && request.method !== "HEAD") return "not a GET for a page";
    if (this.#isSkipped(request.path)) return "not a page (exemptPaths, staticPaths, robots.txt...)";
    if (this.#allowNames(request.agent)) return "its name is in allowNames";
    const [address] = this.#trace(request);
    if (!address) return "its address can't be told";
    if (isLocal(address)) this.#hiddenVisitors(request);
    return this.#letThrough(address, request.agent) ?? address;
  }

  /** Why nobody at this address is ever asked, in words, or null. */
  #letThrough(address: Address, agent: string): string | null {
    if (isLocal(address)) return "this server or a private network";
    if (this.lists.inside("search", address)) return "a search engine's own crawler";
    // By name only while the lists don't have the monitors' addresses.
    if (this.lists.inside("monitors", address) || (MONITORS.test(agent) && !this.lists.has("monitors"))) return "an uptime monitor";
    return this.#allowed.has(address) ? "in allowIps" : null;
  }

  /** What the names, the lists and the traffic watcher have on somebody, before looking at what they do. */
  async #onAList(address: Address, agent: string): Promise<Reason | ""> {
    if (this.names.isScraper(agent) || this.#askNames(agent)) return "name";
    if (this.#asked.has(address) || this.lists.inside("scrapers", address)) return "scraper";
    if (this.lists.inside("vpn", address)) return "vpn";
    // Nobody lives at Cloudflare's: that is a program on its own servers.
    if (this.lists.inside("cloud", address) || this.lists.isCloudflare(address)) return "cloud";
    if (this.settings.askAbroad && this.lists.abroad(address)) return "abroad";
    return (await this.watcher.isWatched(address)) ? "watcher" : "";
  }

  /** Cheap things first. The sign-in is asked after this, and only when it matters. */
  async #look(request: Request): Promise<Found> {
    if (!(await this.isOn())) return { reason: "" };
    const address = this.#leftAlone(request);
    if (typeof address === "string") return { reason: "" };
    const passed = readPass(this.settings.secretKey, request.cookies.get(COOKIE) ?? "", this.#clock());
    // Counted by the pass, not the address: a school behind one address shares no limit, and passing again starts a new
    // count. There is nobody to unwatch, so no address either.
    if (passed) return { reason: (await this.watcher.tooMany(`pass:${passed}`, request.target)) ? "pages" : "" };
    return { reason: await this.#reason(request, address), address };
  }

  async #reason(request: Request, address: Address): Promise<Reason | ""> {
    const { agent, path } = request;
    const { notHidden, visitorCookie } = this.settings;
    if (isHidden(path, notHidden)) {
      await this.watcher.catch(address, "hidden file");
      return "watcher";
    }
    if (await this.watcher.tooMany(address.text, request.target)) return "pages";
    const reason = await this.#onAList(address, agent);
    if (reason === "watcher") await this.watcher.seenAgain(address);
    if (reason) return reason;
    if (this.#isHttps(request) && isNotABrowser(request)) return "browser"; // browsers send those headers over https only
    if (HONEST.test(agent)) return "";
    if (visitorCookie && (await this.watcher.neverKeepsCookies(address, request.cookies.has(visitorCookie), request.visit.route))) return "watcher";
    return this.#wentStraightThere(request) ? "direct" : "";
  }

  /** At one of askStraightTo, from nowhere (typed in, a bookmark, a link in a message) and with no cookie. */
  #wentStraightThere(request: Request): boolean {
    const { askStraightTo, visitorCookie } = this.settings;
    if (!askStraightTo.some((start) => request.path.startsWith(start))) return false;
    if (request.header("referer") || (request.headers.get("sec-fetch-site") ?? "none") !== "none") return false;
    return visitorCookie ? !request.cookies.has(visitorCookie) : [...request.cookies.keys()].every((name) => CSRF_COOKIES.has(name.toLowerCase()));
  }

  /** Every visitor looks like this server: say so, because then nobody is ever asked. */
  #hiddenVisitors(request: Request): void {
    const host = request.header("host").replace(/:\d+$/, "");
    const proxied = request.headers.has("x-forwarded-for") || request.headers.has("x-real-ip");
    if (proxied && !this.settings.addressHeader && !HERE.has(host)) {
      this.#tellOnce("header", "visitors come through a proxy, but addressHeader isn't set, so nobody is asked anything");
    }
  }

  #tellOnce(what: string, text: string): void {
    if (this.#told.has(what)) return;
    this.#told.add(what);
    this.settings.log.warn(`scraper-check: ${text}`);
  }

  async #settle(request: Request, { reason, address }: Found, signedIn: boolean): Promise<Answer | null> {
    if (signedIn) {
      if (address) await this.watcher.isAPerson(address, true);
      return null;
    }
    await this.watcher.tally(reason);
    await this.#call(this.settings.onAsked, request, reason);
    return this.settings.onlyWatch ? null : this.#page(request, request.target, { why: reason });
  }

  async #call(callback: Settings["onAsked"], request: Request, reason: string): Promise<void> {
    try {
      await callback?.(request.visit.native, reason);
    } catch (error) {
      this.settings.log.error("scraper-check: a function of yours failed", error);
    }
  }

  // ------------------------------------------------------------------ the check's own page

  #isOwnPage(request: Request): boolean {
    const own = (request.prefix + this.settings.humanPath).replace(/\/$/, "");
    return [own, `${own}/`, `${own}/style.css`].includes(request.path);
  }

  /** The form posts here, and passing goes on to the page they wanted. */
  async #human(request: Request): Promise<Answer> {
    if (request.path.endsWith("/style.css")) {
      return send(request, 200, [["Content-Type", "text/css; charset=utf-8"], ["Cache-Control", "public, max-age=86400"]], css);
    }
    if (!["GET", "HEAD", "POST"].includes(request.method)) {
      return send(request, 405, [["Content-Type", "text/plain"], ["Allow", "GET, HEAD, POST"]], "");
    }
    const form = request.method === "POST" ? await readForm(request) : new URLSearchParams();
    const onward = nextPath(form.get("next") || new URLSearchParams(request.query).get("next") || "/");
    if (!(await this.isOn())) return goOn(onward);
    if (request.method !== "POST") return this.#page(request, onward, { status: 200 });
    const said = form.get("why") ?? "";
    const why = Object.hasOwn(WHY, said) ? said : "";
    if (!(await verify(this.settings, form.get(aboutProvider(this.settings).field) ?? "", this.#ask))) {
      return this.#page(request, onward, { why, failed: true });
    }
    const seconds = this.settings.passHours * 3600;
    const answer = goOn(onward);
    answer.headers.push(["Set-Cookie", passHeader(makePass(this.settings.secretKey, this.#clock() + seconds), seconds, this.#isHttps(request))]);
    await this.#passed(request, why);
    return answer;
  }

  async #passed(request: Request, why: string): Promise<void> {
    await this.#call(this.settings.onPassed, request, why);
    try {
      const [address] = this.#trace(request);
      if (address && !isLocal(address)) await this.watcher.isAPerson(address);
      await this.watcher.tally("passed");
      if (why) await this.watcher.tally(`ok-${why}`);
    } catch (error) {
      // They passed, whatever the store does.
      if (!(error instanceof StoreDown)) throw error;
    }
  }

  /** The check itself. 403 so no search engine or cache keeps it as the page that was asked for. */
  async #page(request: Request, onward: string, { status = 403, why = "", failed = false } = {}): Promise<Answer> {
    const s = this.settings;
    const action = request.prefix + s.humanPath;
    const lang = language(request.header("accept-language"));
    const page: Page = {
      action, style: `${action.replace(/\/$/, "")}/style.css`, next: nextPath(onward), why, failed, siteKey: s.siteKey, provider: aboutProvider(s),
      contact: contactLink(s.contact), lang, words: words[lang], nonce: request.visit.nonce ?? "",
    };
    const html = await (s.template ?? drawPage)(page);
    return { ...send(request, status, [["Content-Type", "text/html; charset=utf-8"], ...NO_STORE], html), asking: true };
  }

  // ------------------------------------------------------------------ for the owner

  /** A Content-Security-Policy header with the check's box let in: for the check page only. */
  csp(policy: string): string {
    return cspWithCheck(policy, this.settings.provider);
  }

  /** robots.txt's part for the AI crawlers. `allow` stays open to them. */
  robotsLines(allow: string[] = []): string[] {
    return [
      "# AI crawlers: please stay out.", ...this.names.current.robots.map((name) => `User-agent: ${name}`),
      ...allow.map((path) => `Allow: ${path}`), "Disallow: /",
    ];
  }

  /** Download every list now. Refused if they aren't good enough; the old file is kept then. */
  async updateLists({ say = () => undefined, warn = (text) => this.settings.log.warn(text) }: { say?: Say; warn?: Say } = {}): Promise<Record<string, number>> {
    const counted = await updateLists(this.settings, this.names, this.#download, say, warn);
    await this.lists.lookNow();
    return counted;
  }

  #ifOld(built: number): void {
    // Beside the visit that noticed: nobody waits for it.
    void updateIfOld(this.settings, () => updateLists(this.settings, this.names, this.#download, () => undefined, (text) => this.settings.log.warn(text)))
      .then((done) => (done ? this.lists.lookNow() : undefined))
      .catch((error) => this.settings.log.error("scraper-check: the address lists were not updated", error));
    if (built && Date.now() / 1000 - built > OLD * 86_400) {
      this.#tellOnce("old", `the address lists are over ${OLD} days old. Addresses change hands, so people get asked for nothing. ` +
        "Run `scraper-check update-lists` every week, or set autoUpdate.");
    }
  }

  /** Would this address be asked, and why? It counts nothing. Null if it isn't an address. */
  async explain(text: string, agent = ""): Promise<[what: string, answer: string][] | null> {
    const address = parseAddress(text);
    if (!address) return null;
    const isOn = await this.isOn();
    await this.lists.refresh(); // for what they say, also when the check is off
    const never = this.#letThrough(address, agent);
    const reason = never ? "" : await this.#onAList(address, agent);
    const answer = !isOn ? "no: the check is off, or has no keys or no lists"
      : never ? `never: ${never}`
      : reason ? `yes: ${WHY[reason]}`
      : "not for its address or name. What it does can still change that";
    return [["Address", address.text], ["On the lists as", this.lists.groupsOf(address).join(", ") || "nothing"], ["Asked", answer]];
  }
}

/** Some load balancers write 203.0.113.9:51234 or [2001:db8::1]:51234. */
function withoutPort(text: string): string {
  const plain = text.trim();
  if (plain.startsWith("[")) return plain.slice(1).split("]", 1)[0] as string;
  return plain.split(":").length === 2 ? (plain.split(":", 1)[0] as string) : plain;
}

/** A program: no name, a program's name, or a browser's name without what it always sends. */
function isNotABrowser(request: Request): boolean {
  const { agent } = request;
  if (!agent || PROGRAMS.test(agent)) return true;
  if (HONEST.test(agent) || !agent.startsWith("Mozilla/")) return false;
  if (!request.headers.has("accept-language")) return true;
  const version = SENDS_FETCH_MODE.exec(agent);
  return Number(version?.[1] ?? 0) >= rules.sends_fetch_mode_since && !request.headers.has("sec-fetch-mode");
}

/** The fields of the check's form. What is no form, or too big for this one, is an empty one. */
async function readForm(request: Request): Promise<URLSearchParams> {
  const body = (await request.visit.body?.(BIGGEST_FORM + 1)) ?? "";
  if (typeof body === "object" && !(body instanceof Uint8Array)) {
    return new URLSearchParams(Object.entries(body).filter((pair): pair is [string, string] => typeof pair[1] === "string"));
  }
  const isForm = request.header("content-type").toLowerCase().startsWith("application/x-www-form-urlencoded");
  if (!isForm || body.length > BIGGEST_FORM) return new URLSearchParams();
  return new URLSearchParams(typeof body === "string" ? body : Buffer.from(body).toString("utf8"));
}

function send(request: Request, status: number, headers: [string, string][], body: string): Answer {
  return { status, headers: [...headers, ["Content-Length", String(Buffer.byteLength(body))]], body: request.method === "HEAD" ? "" : body, asking: false };
}

function goOn(where: string): Answer {
  // A header holds plain characters only. What is encoded already stays as it is.
  const location = Buffer.from(where).toString().replace(/[^\x21-\x7e]+|["<>`{|}]/g, encodeURIComponent);
  return { status: 303, headers: [["Location", location], ["Content-Type", "text/plain"], ["Cache-Control", "no-store"], ["Content-Length", "0"]], body: "", asking: false };
}
