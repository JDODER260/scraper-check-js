/** The address lists a running site goes by: read when first needed, and again when the file is newer. */
import { networks } from "./data.js";
import type { Address } from "./ip.js";
import { builtAt, type Group, GROUPS, type Lists, readLists } from "./packed.js";
import { Ranges } from "./spans.js";

const RECHECK = 600_000; // ms between looks for a newer file
const RECHECK_NONE = 15_000; // the same while there is no file at all

/** Cloudflare's edge, for when a file has none. */
const CLOUDFLARE = Ranges.of(networks.cloudflare);

export class ListsInUse {
  #lists: Lists | null = null;
  #built = 0;
  #looked = -Infinity;
  #looking: Promise<void> | null = null;

  constructor(
    readonly path: string,
    readonly whenLooked: (built: number) => unknown,
  ) {}

  /** Looks for a newer file when it is time. Only while there are no lists yet does a visitor wait for it. */
  async refresh(): Promise<void> {
    if (!this.#looking && performance.now() - this.#looked >= (this.#lists ? RECHECK : RECHECK_NONE)) {
      this.#looking = this.#look().finally(() => {
        this.#looked = performance.now();
        this.#looking = null;
      });
    }
    if (!this.#lists) await this.#looking;
  }

  async #look(): Promise<void> {
    const made = this.path ? await builtAt(this.path) : 0;
    if (made && made !== this.#built) {
      try {
        this.#lists = (await readLists(this.path)).lists;
        this.#built = made;
      } catch {
        // A bad new file: what we have is better.
      }
    }
    await this.whenLooked(this.#built);
  }

  /** Uses a new file now. */
  async lookNow(): Promise<void> {
    await this.#looking;
    this.#looked = -Infinity;
    await this.refresh();
    await this.#looking;
  }

  has(group: Group): boolean {
    return this.#lists?.[group].any() ?? false;
  }

  /** Without lists Google's crawler can't be told from somebody using its name, so then nobody is asked. */
  get ready(): boolean {
    return this.has("search");
  }

  /** Days since the lists in use were made, or null without any. */
  get age(): number | null {
    return this.ready ? (Date.now() / 1000 - this.#built) / 86_400 : null;
  }

  inside(group: Group, address: Address): boolean {
    return this.#lists?.[group].has(address) ?? false;
  }

  groupsOf(address: Address): Group[] {
    return GROUPS.filter((group) => this.inside(group, address));
  }

  isCloudflare(address: Address): boolean {
    return CLOUDFLARE.has(address) || this.inside("cloudflare", address);
  }

  /** Outside homeCountries. false too when it can't be told. */
  abroad(address: Address): boolean {
    return Boolean(this.#lists?.home.any(address.version)) && !this.inside("home", address);
  }
}
