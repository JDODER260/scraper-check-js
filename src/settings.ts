/** Every setting, with what it is when you leave it out, and what can be wrong with one. */
import { providers } from "./data.js";
import { parseNetwork } from "./ip.js";
import { contactLink, type Page } from "./page.js";
import { type ExtraList, listProblems } from "./sources.js";
import { problemWithStore, type Store } from "./store.js";

export type ProviderName = "turnstile" | "hcaptcha" | "recaptcha";
type Later<T> = T | Promise<T>;

/** `Native` is the framework's own request, which your functions are given. */
export interface Settings<Native = any> {
  enabled: boolean;
  /** Who draws the check. The two keys come from them. Without both, nobody is ever asked. */
  provider: ProviderName;
  /** Left out: SCRAPER_CHECK_SITE_KEY and SCRAPER_CHECK_SECRET_KEY in the environment. */
  siteKey: string;
  secretKey: string;
  /** Where the address lists are saved. Without that file, nobody is ever asked. */
  listsFile: string;
  /** true = a running site downloads new lists by itself once they are updateDays old. */
  autoUpdate: boolean;
  updateDays: number;
  /** true = also download the newest names of scrapers from django-scraper-check's page on GitHub. */
  updateNames: boolean;
  /** Lists (by the names in data/sources.json) to leave out, or to add from the ones that are off. */
  listsOff: string[];
  listsOn: string[];
  /** Lists of your own: { "The office VPN": { group: "vpn", url: "https://..." } } */
  extraLists: Record<string, ExtraList>;
  /** The header your own proxy writes the visitor's address in: "X-Real-IP", or "X-Forwarded-For", which is read from
   *  the right. Empty when there is no proxy. */
  addressHeader: string;
  /** Proxies of yours with public addresses (a load balancer, a CDN). Private ones needn't be here. */
  trustedProxies: string[];
  /** false = Cloudflare isn't in front of this site, so whoever comes from there is a program on its servers. */
  behindCloudflare: boolean;
  /** true = count and tell you who would be asked, but show the check to nobody. */
  onlyWatch: boolean;
  /** true = also ask everybody from outside homeCountries. Update the lists after changing those. */
  askAbroad: boolean;
  homeCountries: string[];
  /** Addresses or networks: never asked, and always asked. */
  allowIps: string[];
  askIps: string[];
  /** Parts of a browser's name (User-Agent): always asked, and never asked. Anybody can type a name. */
  askNames: string[];
  allowNames: string[];
  /** Beginnings of addresses that aren't pages: an API, webhooks, downloads. Never asked. */
  exemptPaths: string[];
  /** The same, for the folders your files (pictures, scripts, styles) are in. */
  staticPaths: string[];
  /** Beginnings of addresses that are never taken for hidden files, like "/wp-login.php". */
  notHidden: string[];
  /** A cookie EVERY visitor gets on their first page, if your site has one: who never keeps it is a program. */
  visitorCookie: string;
  /** Beginnings of addresses where a visitor with no cookie and no page before it is asked at once. It can ask real
   *  people who open a link from an email or a message. */
  askStraightTo: string[];
  /** Different pages one visitor may open before being asked (again). */
  pagesAMinute: number;
  pagesAnHour: number;
  passHours: number;
  /** Days an address the traffic watcher caught is kept after it was last seen. */
  keepDays: number;
  /** For who can't do the check: an email address, a phone number, or a page ("/contact/", never asked). */
  contact: string;
  /** The check's own address. The middleware answers it itself. */
  humanPath: string;
  /** Where things are counted. Left out: in this process's memory. RedisStore = shared by all of them. */
  store: Store | undefined;
  /** true for people who are never asked. */
  signedIn: ((request: Native) => Later<unknown>) | undefined;
  /** Called with the reason, when somebody is asked and when somebody passed. */
  onAsked: ((request: Native, reason: string) => unknown) | undefined;
  onPassed: ((request: Native, reason: string) => unknown) | undefined;
  /** Draws your own page in place of the built-in one. Escape what you put in it. */
  template: ((page: Page) => Later<string>) | undefined;
  /** Where what you should know is written. Left out: the console. */
  log: Log;
}

export interface Log {
  warn(text: string): unknown;
  error(text: string, error?: unknown): unknown;
}

const consoleLog: Log = {
  warn: (text) => console.warn(text),
  error: (text, error) => (error === undefined ? console.error(text) : console.error(text, error)),
};

export const DEFAULTS: Settings = {
  enabled: true, provider: "turnstile", siteKey: "", secretKey: "", listsFile: "", autoUpdate: false, updateDays: 7,
  updateNames: false, listsOff: [], listsOn: [], extraLists: {}, addressHeader: "", trustedProxies: [], behindCloudflare: true,
  onlyWatch: false, askAbroad: false, homeCountries: ["US"], allowIps: [], askIps: [], askNames: [], allowNames: [],
  exemptPaths: [], staticPaths: [], notHidden: [], visitorCookie: "", askStraightTo: [], pagesAMinute: 60, pagesAnHour: 600,
  passHours: 12, keepDays: 30, contact: "", humanPath: "/are-you-human/", store: undefined, signedIn: undefined,
  onAsked: undefined, onPassed: undefined, template: undefined, log: consoleLog,
};

const FUNCTIONS = ["signedIn", "onAsked", "onPassed", "template"];
const PATHS = ["exemptPaths", "staticPaths", "notHidden", "askStraightTo"] as const;
const NETWORKS = ["allowIps", "askIps", "trustedProxies"] as const;

/** A setting that can't be right. Its message names every one there is, one a line. */
export class SettingsError extends Error {
  override name = "SettingsError";
}

/** The settings with everything filled in, or a SettingsError that names everything that is wrong. */
export function makeSettings<Native>(given: Partial<Settings<Native>>): Settings<Native> {
  const said = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as Partial<Settings<Native>>;
  const settings: Settings<Native> = {
    ...DEFAULTS,
    siteKey: process.env["SCRAPER_CHECK_SITE_KEY"] ?? "",
    secretKey: process.env["SCRAPER_CHECK_SECRET_KEY"] ?? "",
    ...said,
  };
  const wrong = [...problems(settings)];
  if (wrong.length) throw new SettingsError(wrong.join("\n"));
  return settings;
}

function wrongType(name: string, value: unknown): string | null {
  if (FUNCTIONS.includes(name)) return value === undefined || typeof value === "function" ? null : `${name} is a function.`;
  if (name === "store") return value === undefined ? null : problemWithStore(value);
  const usual = DEFAULTS[name as keyof Settings];
  // The value of a key belongs in no log.
  const shown = name === "secretKey" ? "" : `, not ${JSON.stringify(value)}`;
  if (name === "log") return typeof (value as Log)?.warn === "function" && typeof (value as Log)?.error === "function" ? null : "log has warn and error.";
  if (Array.isArray(usual)) {
    if (!Array.isArray(value)) return `${name} is a list: [${JSON.stringify(value)}].`;
    const odd = value.find((one) => typeof one !== "string");
    return odd === undefined ? null : `${name}: ${JSON.stringify(odd)} isn't text.`;
  }
  if (typeof usual === "number") return typeof value === "number" && value > 0 && value < Infinity ? null : `${name} is a number above 0${shown}.`;
  if (typeof usual === "object") return typeof value === "object" && value && !Array.isArray(value) ? null : `${name} is an object${shown}.`;
  return typeof value === typeof usual ? null : `${name} is ${typeof usual === "boolean" ? "true or false" : "text"}${shown}.`;
}

function* problems(settings: Settings): Generator<string> {
  const names = new Map(Object.keys(DEFAULTS).map((name) => [name.toLowerCase(), name]));
  for (const name of Object.keys(settings)) {
    if (name in DEFAULTS) continue;
    const also = names.get(name.toLowerCase().replaceAll("_", ""));
    yield `There is no setting called "${name}".${also ? ` It is called "${also}".` : ""}`;
  }
  const wrong = Object.keys(DEFAULTS).flatMap((name) => wrongType(name, settings[name as keyof Settings]) ?? []);
  yield* wrong;
  if (wrong.length) return; // the rest would only trip over them
  if (!Object.hasOwn(providers, settings.provider)) yield `provider is one of ${Object.keys(providers).join(", ")}.`;
  for (const name of PATHS) {
    for (const path of settings[name]) if (!path.startsWith("/")) yield `${name}: "${path}" doesn't start with a /.`;
  }
  for (const name of NETWORKS) {
    for (const text of settings[name]) if (!parseNetwork(text)) yield `${name}: "${text}" isn't an address or a network.`;
  }
  for (const text of listProblems(settings)) yield `The lists: ${text}`;
  if (!/^(\/[A-Za-z0-9._~-]+)+\/?$/.test(settings.humanPath)) {
    yield `humanPath is a path of its own on this site, like "${DEFAULTS.humanPath}", not "${settings.humanPath}".`;
  }
  if (settings.addressHeader && !/^[A-Za-z0-9!#$%&'*+.^`|~-]+$/.test(settings.addressHeader)) {
    yield `addressHeader is the header as it is sent, like "X-Real-IP", not "${settings.addressHeader}".`;
  }
}

/** What isn't wrong, but means that nobody is asked, or not what you'd think. */
export function worries(settings: Settings): string[] {
  const found: string[] = [];
  if (settings.contact && !contactLink(settings.contact)) {
    found.push("contact is an email address, a phone number, or a page: \"/contact/\" or \"https://...\". It isn't shown now.");
  }
  for (const name of ["exemptPaths", "staticPaths"] as const) {
    if (settings[name].includes("/")) {
      found.push(`${name} has "/" in it, which every address begins with, so nobody is ever asked. To switch the check off, set enabled to false.`);
    }
  }
  if (settings.askAbroad && !settings.homeCountries.length) found.push("askAbroad is on without any homeCountries, so nobody is asked for being abroad.");
  if (!settings.enabled) return found;
  if (settings.onlyWatch) found.push("onlyWatch is on: it counts who would be asked, and asks nobody.");
  if (!settings.siteKey || !settings.secretKey) found.push("siteKey and secretKey aren't both set, so nobody is asked anything.");
  else if (!settings.listsFile) found.push("listsFile isn't set, so nobody is asked anything.");
  return found;
}
