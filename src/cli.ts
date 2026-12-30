/** scraper-check update-lists | explain | kept-about | report. The frameworks' packages use these too. */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { ScraperCheck, WHY, type Reason } from "./core.js";
import { parseAddress } from "./ip.js";
import type { Settings } from "./settings.js";
import { MemoryStore } from "./store.js";

const HELP = `scraper-check [--config FILE] [--lists-file FILE] COMMAND

  update-lists                    download the newest address lists
  explain ADDRESS [--name NAME]   would this address be asked, and why? NAME is a browser's User-Agent
  report [--days 7]               who was asked, day by day
  kept-about ADDRESS [--delete]   everything kept about an address. --delete takes it away, for good

FILE is JSON with your settings, or a .js or .mjs file whose default export they are.`;

export async function readSettings(file: string): Promise<Partial<Settings>> {
  const path = resolve(file);
  if (!path.endsWith(".json")) return ((await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(path).href)) as { default: Partial<Settings> }).default;
  const found = JSON.parse(await readFile(path, "utf8")) as Partial<Settings>;
  if (found.listsFile) found.listsFile = resolve(dirname(path), found.listsFile); // beside that file, wherever this was started
  return found;
}

/** Runs one command, and gives the program's exit code. */
export async function run(args: string[], say: (text: string) => unknown = console.log): Promise<number> {
  const string = { type: "string" } as const;
  const boolean = { type: "boolean" } as const;
  let given;
  let check: ScraperCheck;
  try {
    given = parseArgs({
      args, allowPositionals: true,
      options: { config: string, "lists-file": string, name: string, days: string, delete: boolean, help: boolean },
    });
    if (given.values.help || !given.positionals.length) {
      say(HELP);
      return given.values.help ? 0 : 2;
    }
    const settings = given.values.config ? await readSettings(given.values.config) : {};
    if (given.values["lists-file"]) settings.listsFile = given.values["lists-file"];
    check = new ScraperCheck({ ...settings, autoUpdate: false, log: { warn: say, error: say } });
  } catch (error) {
    say((error as Error).message);
    return 2;
  }
  const { positionals: [command, address = ""], values } = given;
  const onlyHere = () => {
    if (check.store instanceof MemoryStore) say("The store is this program's own memory, so what the running site counted isn't seen here. Use Redis for that.");
  };
  if (command === "update-lists") {
    try {
      const counted = await check.updateLists({ say, warn: say });
      say(`Saved ${Object.keys(counted).length} lists to ${check.settings.listsFile}`);
      return 0;
    } catch (error) {
      say((error as Error).message);
      return 1;
    }
  }
  if (command === "report") {
    onlyHere();
    await check.lists.refresh();
    const { age } = check.lists;
    say(age === null ? "No address lists yet: nobody is asked." : `Address lists: ${Math.round(age)} days old`);
    for (const [day, row] of Object.entries(await check.watcher.totals(Number(values.days ?? 7) || 7))) {
      const asked = Object.entries(row).filter(([what]) => what in WHY).sort((a, b) => b[1] - a[1]);
      say(`${day}: asked ${asked.reduce((sum, [, n]) => sum + n, 0)}, passed ${row["passed"] ?? 0}`);
      for (const [what, n] of asked) say(`    ${WHY[what as Reason]}: ${n} (${row[`ok-${what}`] ?? 0} passed)`);
    }
    return 0;
  }
  if (command !== "explain" && command !== "kept-about") {
    say(HELP);
    return 2;
  }
  const who = parseAddress(address);
  if (!who) {
    say(`"${address}" isn't an address.`);
    return 1;
  }
  if (command === "explain") {
    for (const [what, answer] of (await check.explain(address, values.name)) ?? []) say(`${what}: ${answer}`);
    return 0;
  }
  onlyHere();
  const kept = await check.watcher.keptAbout(who);
  for (const [key, value] of Object.entries(kept)) say(`${key} = ${value}`);
  if (values.delete) await check.watcher.forgetAbout(who);
  const n = Object.keys(kept).length;
  say(!n ? "Nothing is kept." : values.delete ? "Deleted." : `${n} things. --delete takes them away.`);
  return 0;
}
