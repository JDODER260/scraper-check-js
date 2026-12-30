/** For tests, yours too: a tiny set of address lists, what a real browser sends, and a provider that needs no internet. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Parts } from "./core.js";
import { type Group, saveLists } from "./packed.js";
import type { Settings } from "./settings.js";
import { spansOf } from "./spans.js";

export const HOME = "8.20.30.40"; // a home in the USA
export const ABROAD = "51.37.1.2"; // a home in Ireland, on no list
export const CLOUD = "3.10.20.30";
export const SCRAPER = "11.22.33.7";
export const VPN = "9.9.8.1";
export const GOOGLE = "66.249.64.5";

export const LISTS: Partial<Record<Group, string[]>> = {
  cloud: ["3.0.0.0/9", "2600:1f00::/24", "66.249.64.0/20"], // Google's crawlers are in a cloud list too
  scrapers: ["11.22.33.0/24", "8.30.0.9"],
  vpn: ["9.9.8.0/24"],
  home: ["3.0.0.0/8", "8.0.0.0/8", "9.0.0.0/8", "66.0.0.0/8", "104.0.0.0/8", "2600::/12"],
  search: ["66.249.64.0/27"],
  monitors: ["9.8.7.6"],
};

export const BROWSER: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-mode": "navigate",
};

/** Settings that switch the check on with LISTS. Send the visitor's address in X-Real-IP. */
export async function testSettings(changed: Partial<Settings> = {}): Promise<Partial<Settings>> {
  const listsFile = join(await mkdtemp(join(tmpdir(), "scraper-check-")), "addresses.bin");
  const groups = Object.fromEntries(Object.entries(LISTS).map(([group, networks]) => [group, spansOf(networks)]));
  await saveLists(listsFile, groups, { built: 32_503_680_000 });
  return { siteKey: "site-key", secretKey: "secret-key", listsFile, addressHeader: "X-Real-IP", log: { warn: () => undefined, error: () => undefined }, ...changed };
}

/** new ScraperCheck(settings, testParts): the token "good" passes, and no other. */
export const testParts: Parts = { ask: async (_, fields) => ({ success: fields["response"] === "good" }) };

/** What a browser posts to the check's page after doing the check. */
export const goodForm = (next = "/", why = ""): string => new URLSearchParams({ "cf-turnstile-response": "good", next, why }).toString();
