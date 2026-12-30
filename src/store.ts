/** Where things are counted and remembered: in this process's memory, or in Redis, shared by all of them. */
type Later<T> = T | Promise<T>;

/** A store of your own is any object with these five. Times are in seconds. One that fails stops nobody: the visitor is
 *  let through. */
export interface Store {
  /** Only if the key isn't there. Whether it was put there. */
  add(key: string, value: string, seconds: number): Later<boolean>;
  /** One more. A new key starts at 1 and lives that long. */
  incr(key: string, seconds: number): Later<number>;
  get(key: string): Later<string | null | undefined>;
  set(key: string, value: string, seconds: number): Later<unknown>;
  delete(key: string): Later<unknown>;
}

const METHODS = ["add", "incr", "get", "set", "delete"] as const;
const A_DAY = 24 * 60 * 60;
const REST = 5_000; // ms a store that failed is left alone
const SLOW = 1_000; // ms a visitor waits for it

export function problemWithStore(store: unknown): string | null {
  const missing = METHODS.filter((name) => typeof (store as Partial<Store> | null)?.[name] !== "function");
  return missing.length ? `store has no ${missing.join(" and no ")}.` : null;
}

/** Entries that live about as long as each other. The one unused for longest goes when it is full. */
class Shelf {
  readonly held = new Map<string, { value: string; until: number }>();
  #swept = 0;

  constructor(readonly most: number) {}

  get(key: string, now: number): { value: string; until: number } | null {
    const found = this.held.get(key);
    if (!found) return null;
    this.held.delete(key);
    if (found.until <= now) return null;
    this.held.set(key, found); // a Map remembers the order, so this makes it the newest
    return found;
  }

  put(key: string, value: string, until: number, now: number): void {
    if (Math.abs(now - this.#swept) >= 60) {
      this.#swept = now;
      for (const [old, { until: ends }] of this.held) if (ends <= now) this.held.delete(old);
    }
    this.held.delete(key);
    this.held.set(key, { value, until });
    if (this.held.size > this.most) this.held.delete(this.held.keys().next().value as string);
  }
}

/** In this process's memory. Every worker process counts for itself, so with three the limits are about three times as
 *  high, and a restart forgets everything.
 *
 *  It never holds more than `most` pages and page counts, and `most` watched addresses and people: apart, so that a flood
 *  of visitors can't push the watched addresses out. */
export class MemoryStore implements Store {
  readonly #short: Shelf;
  readonly #long: Shelf;
  readonly #clock: () => number;

  constructor({ most = 100_000, clock = () => Date.now() / 1000 }: { most?: number; clock?: () => number } = {}) {
    this.#short = new Shelf(most);
    this.#long = new Shelf(most);
    this.#clock = clock;
  }

  get size(): number {
    return this.#short.held.size + this.#long.held.size;
  }

  add(key: string, value: string, seconds: number): boolean {
    if (this.get(key) !== null) return false;
    this.set(key, value, seconds);
    return true;
  }

  incr(key: string, seconds: number): number {
    const now = this.#clock();
    const found = this.#short.get(key, now) ?? this.#long.get(key, now);
    if (!found) {
      this.set(key, "1", seconds);
      return 1;
    }
    const n = Number(found.value) + 1;
    found.value = String(n);
    return n;
  }

  get(key: string): string | null {
    const now = this.#clock();
    return (this.#short.get(key, now) ?? this.#long.get(key, now))?.value ?? null;
  }

  set(key: string, value: string, seconds: number): void {
    const now = this.#clock();
    const [shelf, other] = seconds < A_DAY ? [this.#short, this.#long] : [this.#long, this.#short];
    other.held.delete(key);
    shelf.put(key, value, now + seconds, now);
  }

  delete(key: string): void {
    this.#short.held.delete(key);
    this.#long.held.delete(key);
  }
}

/** The client of the package "redis" (connected), or of "ioredis". */
export type RedisClient = { sendCommand(args: string[]): Promise<unknown> } | { call(command: string, ...args: string[]): Promise<unknown> };

// Both in one go, so that a counter can never be left without an end.
const INCR = "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n";

/** In Redis (or Valkey), with your own client: new RedisStore(createClient(...)) or new RedisStore(new Redis(...)). */
export class RedisStore implements Store {
  readonly #send: (...args: string[]) => Promise<unknown>;

  constructor(client: RedisClient) {
    if ("call" in client && typeof client.call === "function") this.#send = (command, ...args) => client.call(command as string, ...args);
    else if ("sendCommand" in client && typeof client.sendCommand === "function") this.#send = (...args) => client.sendCommand(args);
    else throw new TypeError('RedisStore takes a client of the package "redis" or "ioredis".');
  }

  async add(key: string, value: string, seconds: number): Promise<boolean> {
    return (await this.#send("SET", key, value, "NX", "EX", whole(seconds))) !== null;
  }

  async incr(key: string, seconds: number): Promise<number> {
    return Number(await this.#send("EVAL", INCR, "1", key, whole(seconds)));
  }

  async get(key: string): Promise<string | null> {
    const found = await this.#send("GET", key);
    return found === null || found === undefined ? null : String(found);
  }

  async set(key: string, value: string, seconds: number): Promise<void> {
    await this.#send("SET", key, value, "EX", whole(seconds));
  }

  async delete(key: string): Promise<void> {
    await this.#send("DEL", key);
  }
}

const whole = (seconds: number) => String(Math.max(1, Math.floor(seconds)));

/** The store failed a moment ago. */
export class StoreDown extends Error {}

/** A store that is left alone for a few seconds after it failed, so that visitors don't all wait for it in turn. */
export class Guarded implements Store {
  #until = -Infinity;

  constructor(
    readonly store: Store,
    readonly tell: (text: string) => unknown,
  ) {}

  async #do<T>(work: () => Later<T>): Promise<T> {
    if (performance.now() < this.#until) throw new StoreDown();
    let timer: NodeJS.Timeout | undefined;
    try {
      const answer = work();
      if (!(answer instanceof Promise)) return answer;
      const tooSlow = new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error("too slow")), SLOW);
      });
      return await Promise.race([answer, tooSlow]);
    } catch (error) {
      this.#until = performance.now() + REST;
      this.tell(`scraper-check: the store failed (${(error as Error)?.message}), so nobody is asked for a moment`);
      throw new StoreDown();
    } finally {
      clearTimeout(timer);
    }
  }

  add = (key: string, value: string, seconds: number) => this.#do(() => this.store.add(key, value, seconds));
  incr = (key: string, seconds: number) => this.#do(() => this.store.incr(key, seconds));
  get = (key: string) => this.#do(() => this.store.get(key));
  set = (key: string, value: string, seconds: number) => this.#do(() => this.store.set(key, value, seconds));
  delete = (key: string) => this.#do(() => this.store.delete(key));
}
