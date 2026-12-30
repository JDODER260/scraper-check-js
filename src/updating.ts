/** Downloading the lists: by `scraper-check update-lists`, or by the site itself (autoUpdate). */
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { NAMES_URL, type Names } from "./names.js";
import { beside, builtAt, type Group, GROUPS, saveLists } from "./packed.js";
import type { Settings } from "./settings.js";
import { readSource, wantedLists } from "./sources.js";
import { joined, noSpans, type Spans } from "./spans.js";

const BIGGEST = 80 * 1024 * 1024; // no list is near this
const TIMEOUT = 60_000;
const TRY_AGAIN = 6 * 60 * 60_000; // ms before a failed update by the site itself is tried again
const CUT_OFF = 30 * 60_000; // one that never finished, because the site was restarted in the middle

export type Download = (url: string) => Promise<string>;
export type Say = (text: string) => unknown;

/** The new lists aren't good enough to use. The old file is kept. */
export class Refused extends Error {
  override name = "Refused";
}

/** A list, over https (or a file of the site's own). Anything else is an error. */
export const download: Download = async (url) => {
  if (url.startsWith("file://")) return readFile(fileURLToPath(url), "utf8");
  const signal = AbortSignal.timeout(TIMEOUT);
  let where = new URL(url);
  for (let hops = 0; hops < 10; hops++) {
    if (where.protocol !== "https:") throw new Error("only https:// and file:// addresses");
    const answer = await fetch(where, { headers: { "user-agent": "Mozilla/5.0 (compatible; address list update)" }, redirect: "manual", signal });
    const onward = answer.status >= 300 && answer.status < 400 ? answer.headers.get("location") : null;
    if (onward) {
      await answer.body?.cancel();
      where = new URL(onward, where);
      continue;
    }
    if (!answer.ok || !answer.body) throw new Error(`answered ${answer.status}`);
    return readSome(answer.body);
  }
  throw new Error("sent on too often");
};

async function readSome(body: AsyncIterable<Uint8Array>): Promise<string> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of body) {
    size += piece.length;
    if (size > BIGGEST) throw new Error("far too big");
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString("utf8");
}

/** Download every list and save the file. How many addresses or networks each list had.
 *
 *  One list being down is only reported, unless it is a needed one. A pile that came back far too small or too wide is
 *  Refused, and the old file kept. */
export async function updateLists(
  settings: Settings, names: Names, get: Download, say: Say, warn: Say,
): Promise<Record<string, number>> {
  if (!settings.listsFile) throw new Refused("listsFile isn't set, so there is nowhere to save the lists.");
  if (settings.updateNames) {
    try {
      await names.save(await get(NAMES_URL));
      say("Newest names: saved");
    } catch (error) {
      warn(`Newest names: skipped (${(error as Error)?.message})`);
    }
  }
  const wanted = wantedLists(settings);
  const rows = Object.fromEntries(GROUPS.map((group) => [group, noSpans()])) as Record<Group, Spans>;
  const counted: Record<string, number> = {};
  let last = { url: "", text: "" };
  for (const [name, source] of [...wanted].sort(([, a], [, b]) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))) {
    let spans: Spans;
    try {
      if (last.url !== source.url) {
        last = { url: "", text: "" }; // let go of the old one first: some are large
        last = { url: source.url, text: await get(source.url) };
      }
      spans = await readSource(source.format, last.text, { homeCountries: settings.homeCountries, names: names.current });
    } catch (error) {
      if (source.needed) throw new Refused(`${name}: ${(error as Error)?.message} (needed; the old file is kept)`);
      warn(`${name}: skipped (${(error as Error)?.message})`);
      continue;
    }
    counted[name] = spans[4].length + spans[6].length;
    const pile = rows[source.group];
    for (const row of spans[4]) pile[4].push(row);
    for (const row of spans[6]) pile[6].push(row);
  }
  for (const group of GROUPS) rows[group] = joined(rows[group]);
  refuseOdd(rows, settings.homeCountries);
  await saveLists(settings.listsFile, rows, { sources: counted });
  for (const name of wanted.keys()) if (name in counted) say(`${name}: ${counted[name]}`);
  return counted;
}

/** Half a list of a country would send half its people to the check, and so on: refuse those. */
function refuseOdd(groups: Record<Group, Spans>, homeCountries: string[]): void {
  const size = (group: Group) => groups[group][4].reduce((sum, [first, last]) => sum + last - first + 1, 0);
  const wrong: string[] = [];
  if (homeCountries.length) {
    const usa = homeCountries.some((code) => code.toUpperCase() === "US"); // the one whose size is known here
    if (!size("home") || (usa && (size("home") < 1_200_000_000 || groups.home[6].length < 10_000))) wrong.push("home countries");
  }
  if (groups.cloud[4].length < 1000) wrong.push("cloud");
  if (!groups.search[4].length) wrong.push("search");
  // Gone wrong the other way: nobody's list covers a quarter of the internet.
  wrong.push(...(["cloud", "scrapers", "vpn"] as const).filter((group) => size(group) > 1_100_000_000));
  // Let through without a look, so these must stay small.
  wrong.push(...(["search", "monitors"] as const).filter((group) => size(group) > 20_000_000));
  if (wrong.length) throw new Refused(`Came back wrong, the old file is kept: ${wrong.join(", ")}`);
}

/** One process at a time, and after a failure not again for a while. */
async function ourTurn(lock: string): Promise<boolean> {
  try {
    await mkdir(dirname(lock), { recursive: true });
    const before = await stat(lock).catch(() => null);
    if (before && Date.now() - before.mtimeMs > (before.size ? TRY_AGAIN : CUT_OFF)) await unlink(lock);
    await (await open(lock, "wx")).close();
    return true;
  } catch {
    return false;
  }
}

/** Do the work beside the site's own, if the lists are missing or old and it was asked for. Whether it was done. */
export async function updateIfOld(settings: Settings, work: () => Promise<unknown>): Promise<boolean> {
  if (!settings.autoUpdate || !settings.enabled || !settings.listsFile) return false;
  if (Date.now() / 1000 - (await builtAt(settings.listsFile)) < settings.updateDays * 86_400) return false;
  const lock = beside(settings.listsFile, ".updating");
  if (!(await ourTurn(lock))) return false;
  try {
    await work();
    await unlink(lock);
    return true;
  } catch (error) {
    settings.log.warn(`scraper-check: the address lists were not updated: ${(error as Error)?.message}`);
    await writeFile(lock, "failed").catch(() => undefined);
    return false;
  }
}
