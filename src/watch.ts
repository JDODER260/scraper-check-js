/** The traffic watcher: finds addresses that behave like programs, from what they ask for, and counts.
 *
 *  - Hidden files: nobody's browser asks for /.env. One request is enough.
 *  - Never keeps a cookie: many page loads in a day, and hardly any of them brings back the cookie the site gave out.
 *
 *  What it finds gets the check for keepDays after it was last seen, never a block. Nobody is watched where somebody signed
 *  in in the last keepDays, or passed the check in the last passHours (a program can pay for that). */
import { createHash } from "node:crypto";

import { rules } from "./data.js";
import { type Address, nameOf } from "./ip.js";
import type { Settings } from "./settings.js";
import type { Store } from "./store.js";

const HIDDEN = new RegExp(rules.hidden, "i");
const { many: MANY, spread_seconds: SPREAD, mostly: MOSTLY } = rules.watcher;
const DAY = 24 * 60 * 60;
const YEAR = 366 * DAY;

export function isHidden(path: string, butNot: string[] = []): boolean {
  return HIDDEN.test(path) && !butNot.some((start) => path.toLowerCase().startsWith(start.toLowerCase()));
}

/** Page loads without the cookie and with it, over that long: is it a program? */
export function mostlyWithout(without: number, kept: number, seconds: number): boolean {
  return without >= MANY && seconds >= SPREAD && without >= MOSTLY * (without + kept);
}

const watchedKey = (address: Address) => `scraper_check:watched:${nameOf(address)}`;
const personKey = (address: Address) => `scraper_check:person:${nameOf(address)}`;

export class Watcher {
  readonly #limits: [window: number, most: number][];

  constructor(
    readonly settings: Settings,
    readonly store: Store,
    readonly clock: () => number,
  ) {
    this.#limits = [[60, settings.pagesAMinute], [3600, settings.pagesAnHour]];
  }

  #day(ago = 0): string {
    return new Date((this.clock() - ago * DAY) * 1000).toISOString().slice(0, 10);
  }

  #pages(who: string, window: number, ago = 0): string {
    return `scraper_check:pages:${window}:${who}:${Math.floor(this.clock() / window) - ago}`;
  }

  async isWatched(address: Address): Promise<boolean> {
    return Boolean(await this.store.get(watchedKey(address)));
  }

  /** Watch this address from now on. true if it is watched. */
  async catch(address: Address, reason: string, detail = ""): Promise<boolean> {
    const person = personKey(address);
    if ((await this.store.get(person)) || (await this.store.get(`${person}:passed`))) return false;
    await this.#remember(address, reason, detail);
    return true;
  }

  async #remember(address: Address, reason = "", detail = ""): Promise<void> {
    const now = Math.floor(this.clock());
    let row: Record<string, unknown> = { reason, detail: detail.slice(0, 200), first_seen: now };
    try {
      const before = JSON.parse((await this.store.get(watchedKey(address))) ?? "null");
      if (before?.last_seen) row = before;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    await this.store.set(watchedKey(address), JSON.stringify({ ...row, last_seen: now }), this.settings.keepDays * DAY);
  }

  /** A watched address came back: its time starts again (written down once an hour at most). */
  async seenAgain(address: Address): Promise<void> {
    if (await this.store.add(`${watchedKey(address)}:seen`, "1", 3600)) await this.#remember(address);
  }

  /** Somebody signed in or passed the check here: not watched any more, and not again for a while. */
  async isAPerson(address: Address, signedIn = false): Promise<void> {
    if (signedIn) await this.store.set(personKey(address), "1", this.settings.keepDays * DAY);
    // Under a name of its own, so that it never shortens the other.
    else await this.store.set(`${personKey(address)}:passed`, "1", this.settings.passHours * 3600);
    await this.store.delete(watchedKey(address));
  }

  /** Count this page; true once it is over either limit. Only different pages count: some pages reload themselves every
   *  few seconds, and nobody copies a site by reloading. */
  async tooMany(who: string, target: string): Promise<boolean> {
    const page = createHash("sha256").update(target).digest("hex").slice(0, 16);
    if (!(await this.store.add(`scraper_check:page:${who}:${page}`, "1", 3600))) return false;
    const counted = this.#limits.map(async ([window, most]) => (await this.store.incr(this.#pages(who, window), window + 5)) > most);
    return (await Promise.all(counted)).includes(true);
  }

  /** Count this page load; true once the address is one that never keeps the cookie. */
  async neverKeepsCookies(address: Address, hasCookie: boolean, route?: string): Promise<boolean> {
    const base = `scraper_check:day:${this.#day()}:${nameOf(address)}`;
    if (hasCookie) {
      await this.store.incr(`${base}:kept`, DAY);
      return false;
    }
    const now = this.clock();
    await this.store.add(`${base}:first`, String(Math.floor(now)), DAY);
    const without = await this.store.incr(`${base}:without`, DAY);
    if (without < MANY) return false;
    const kept = Number((await this.store.get(`${base}:kept`)) ?? 0);
    const first = Number((await this.store.get(`${base}:first`)) ?? now);
    if (!mostlyWithout(without, kept, now - first)) return false;
    return this.catch(address, "never keeps a cookie", `${without} visits${route ? `, last to ${route}` : ""}`);
  }

  /** One more check shown (its reason), or "passed", for the owner's daily totals. */
  async tally(what: string): Promise<void> {
    await this.store.incr(`scraper_check:tally:${this.#day()}:${what}`, YEAR);
  }

  /** { "2026-12-30": { cloud: 12, passed: 1, "ok-cloud": 1 }, ... }, the newest day first. */
  async totals(days = 7): Promise<Record<string, Record<string, number>>> {
    const reasons = Object.keys(rules.why);
    const kinds = [...reasons, "passed", ...reasons.map((reason) => `ok-${reason}`)];
    const found: Record<string, Record<string, number>> = {};
    for (let ago = 0; ago < days; ago++) {
      const day = this.#day(ago);
      const row = await Promise.all(kinds.map(async (what) => [what, Number((await this.store.get(`scraper_check:tally:${day}:${what}`)) ?? 0)] as const));
      found[day] = Object.fromEntries(row.filter(([, n]) => n));
    }
    return found;
  }

  /** Everything kept about somebody, for when they ask. Not which pages were opened: that is only kept as fingerprints,
   *  for an hour. */
  async keptAbout(address: Address): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    for (const key of this.#names(address)) {
      const value = await this.store.get(key);
      if (value !== null && value !== undefined) found[key] = value;
    }
    return found;
  }

  async forgetAbout(address: Address): Promise<void> {
    for (const key of this.#names(address)) await this.store.delete(key);
  }

  #names(address: Address): string[] {
    const watched = watchedKey(address);
    const person = personKey(address);
    const days = [0, 1].map((ago) => `scraper_check:day:${this.#day(ago)}:${nameOf(address)}`);
    return [
      watched, `${watched}:seen`, person, `${person}:passed`,
      ...days.flatMap((day) => ["first", "kept", "without"].map((what) => `${day}:${what}`)),
      ...this.#limits.flatMap(([window]) => [0, 1].map((ago) => this.#pages(address.text, window, ago))),
    ];
  }
}
