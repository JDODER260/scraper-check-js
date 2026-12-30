/** Names: of scrapers, of hosting and VPN companies, and of the AI crawlers for robots.txt.
 *
 *  They are plain text in data/names.json. Being in that file accuses nobody of anything: all that follows is a check a
 *  person passes in a second. With updateNames the weekly update also downloads the newest names.json. What comes from
 *  there is treated as a stranger's: names only, never patterns, not too many, and none that a real browser, a search
 *  engine or a link preview has. */
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { names as packaged, rules } from "./data.js";
import { writeWhole } from "./packed.js";

export const NAMES_URL =
  "https://raw.githubusercontent.com/JDODER260/django-scraper-check/main/scraper_check/data/names.json";
const RECHECK = 600_000;
const KINDS = ["scrapers", "hosting", "vpn", "not_hosting", "robots"] as const;
export type NameLists = Record<(typeof KINDS)[number], string[]>;

const PLAIN = new RegExp(`^(?:${rules.plain_name})$`);
const HOST_IN_IT = new RegExp(rules.host_in_it, "i");
const INNOCENT = rules.innocent.map((agent) => agent.toLowerCase());

/** The names, or an error saying what is wrong with them. */
export function checkedNames(data: unknown): NameLists {
  const lists = data as Partial<Record<string, unknown>> | null;
  if (typeof lists !== "object" || !lists || !KINDS.every((kind) => Array.isArray(lists[kind]))) throw new Error("not a list of names");
  for (const kind of KINDS) {
    const names = lists[kind] as unknown[];
    if (names.length > rules.most_names) throw new Error(`too many names in ${kind}`);
    const odd = names.find((name) => typeof name !== "string" || !PLAIN.test(name));
    if (odd !== undefined) throw new Error(`not a plain name in ${kind}: ${JSON.stringify(odd).slice(0, 60)}`);
  }
  const good = Object.fromEntries(KINDS.map((kind) => [kind, [...(lists[kind] as string[])]])) as NameLists;
  for (const name of good.scrapers) {
    if (name.length < 5 || INNOCENT.some((agent) => agent.includes(name.toLowerCase()))) {
      throw new Error(`${JSON.stringify(name)} would match people's browsers or a search engine`);
    }
  }
  for (const name of [...good.hosting, ...good.vpn]) {
    if (rules.home_companies.some((home) => home.includes(name.toLowerCase()) || name.toLowerCase().includes(home))) {
      throw new Error(`${JSON.stringify(name)} would match people's home connections`);
    }
  }
  return good;
}

const escaped = (name: string) => name.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** A function that says whether one of these names is in a browser's name. */
export function matcher(names: readonly string[]): (agent: string) => boolean {
  if (!names.length) return () => false;
  const pattern = new RegExp(names.map(escaped).join("|"), "i");
  return (agent) => pattern.test(agent);
}

/** A function that says whether the owner of a network, as the routing tables name it, is such a company. */
export function companyMatcher(names: NameLists, kind: "hosting" | "vpn"): (owner: string) => boolean {
  const words = (all: string[]) => new RegExp(`(?<![a-z0-9])(?:${all.map(escaped).join("|")})(?![a-z0-9])`, "i");
  const [yes, no] = [words(names[kind]), words(names.not_hosting)];
  const known = new Map<string, boolean>(); // a company has many networks
  return (owner) => {
    let answer = known.get(owner);
    if (answer === undefined) {
      const plain = owner.replace(/[-_,]/g, " ");
      answer = (yes.test(plain) || (kind === "hosting" && HOST_IN_IT.test(plain))) && !no.test(plain);
      known.set(owner, answer);
    }
    return answer;
  };
}

/** The names in use: the packaged ones, or newer downloaded ones. */
export class Names {
  #lists: NameLists = checkedNames(packaged);
  #isScraper = matcher(this.#lists.scrapers);
  #looked = -Infinity;
  #changed = 0;
  readonly #path: string;

  /** `listsFile` is empty when nothing is to be downloaded. */
  constructor(listsFile: string) {
    this.#path = listsFile && join(dirname(listsFile), "names.json");
    if (basename(listsFile) === "names.json") throw new Error("the lists file can't be called names.json");
  }

  get current(): NameLists {
    return this.#lists;
  }

  isScraper(agent: string): boolean {
    return this.#isScraper(agent);
  }

  /** Reads newer names, if there are any. A bad file changes nothing. */
  async refresh(): Promise<void> {
    if (!this.#path || performance.now() - this.#looked < RECHECK) return;
    this.#looked = performance.now();
    try {
      const { mtimeMs } = await stat(this.#path);
      if (mtimeMs === this.#changed) return;
      this.#changed = mtimeMs;
      this.#use(checkedNames(JSON.parse(await readFile(this.#path, "utf8"))));
    } catch {
      // None yet, or a bad one: what we have is better.
    }
  }

  /** Keeps a downloaded names.json, if there is nothing wrong with it. */
  async save(text: string): Promise<void> {
    const lists = checkedNames(JSON.parse(text));
    await writeWhole(this.#path, JSON.stringify(lists));
    this.#use(lists);
  }

  #use(lists: NameLists): void {
    this.#lists = lists;
    this.#isScraper = matcher(lists.scrapers);
  }
}
