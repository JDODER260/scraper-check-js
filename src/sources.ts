/** Where the address lists come from, on what terms, and how each is read.
 *
 *  This package contains no lists: your server downloads them from the people who make them (data/sources.json). The ones
 *  that are off have terms you must read yourself first; name them in listsOn if they suit you. */
import { setImmediate as othersFirst } from "node:timers/promises";

import { sources as DATA } from "./data.js";
import { SPACE, trimmed } from "./ip.js";
import { companyMatcher, type NameLists } from "./names.js";
import { GROUPS, type Group } from "./packed.js";
import { addNetwork, joined, noSpans, type Spans } from "./spans.js";

type Format = "lines" | "prefixes" | "aws" | "oracle" | "home" | "hosting" | "vpn";

export interface Source {
  group: Group;
  url: string;
  format: Format;
  terms: string;
  terms_url: string;
  on: boolean;
  needed: boolean;
}

export interface ExtraList {
  group: Exclude<Group, "home">;
  url: string;
  format?: "lines" | "prefixes";
}

/** The settings that say which lists are used. */
export interface ListChoice {
  listsOff: string[];
  listsOn: string[];
  extraLists: Record<string, ExtraList>;
  homeCountries: string[];
}

const SOURCES = new Map(Object.entries(DATA as Record<string, Source>));
const EXTRA_FORMATS = ["lines", "prefixes"];

/** What is wrong with listsOn, listsOff and extraLists, in words. */
export function listProblems({ listsOn, listsOff, extraLists }: ListChoice): string[] {
  const found = [...listsOn, ...listsOff].filter((name) => !SOURCES.has(name)).map((name) => `there is no list called "${name}".`);
  for (const name of listsOff) if (SOURCES.get(name)?.needed) found.push(`"${name}" can't be left out: the check needs it.`);
  for (const [name, extra] of Object.entries(extraLists)) {
    const { group, url, format = "lines", ...more } = (extra ?? {}) as Partial<ExtraList>;
    if (!group || !url || Object.keys(more).length) found.push(`"${name}" needs a group and a url (and may have a format).`);
    else if (!GROUPS.includes(group) || (group as Group) === "home") found.push(`"${name}": there is no group "${group}".`);
    else if (!/^(https|file):\/\//.test(url)) found.push(`"${name}": only https:// and file:// addresses.`);
    else if (!EXTRA_FORMATS.includes(format)) found.push(`"${name}": the format is one of ${EXTRA_FORMATS.join(", ")}.`);
  }
  return found;
}

/** The lists this site uses, by name. */
export function wantedLists({ listsOn, listsOff, extraLists, homeCountries }: ListChoice): Map<string, Source> {
  const isWanted = (name: string, source: Source) =>
    (source.on || listsOn.includes(name)) &&
    (source.needed || !listsOff.includes(name)) &&
    (source.group !== "home" || homeCountries.length > 0);
  const found = new Map([...SOURCES].filter(([name, source]) => isWanted(name, source)));
  for (const [name, { group, url, format = "lines" }] of Object.entries(extraLists)) {
    found.set(name, { group, url, format, terms: "Your own", terms_url: "", on: true, needed: false });
  }
  return found;
}

// ------------------------------------------------------------------ reading them

/** What the readers go by besides the text. */
export interface ReadingContext {
  homeCountries: string[];
  names: NameLists;
}

/** The networks in a downloaded list, joined up. Lets the server do other work every few milliseconds. */
export async function readSource(format: Format, text: string, { homeCountries, names }: ReadingContext): Promise<Spans> {
  switch (format) {
    case "home": {
      const wanted = new Set(homeCountries.map((code) => code.toUpperCase()));
      return readNumbers(text, ([country = ""]) => wanted.has(country));
    }
    case "hosting":
    case "vpn": {
      const isOne = companyMatcher(names, format);
      return readNumbers(text, (rest) => isOne(rest.at(-1) ?? ""));
    }
    case "lines":
      return readLines(text);
    default:
      return readNetworks(jsonNetworks[format](JSON.parse(text)));
  }
}

interface Prefix {
  ipv4Prefix?: string;
  ipv6Prefix?: string;
}

const jsonNetworks: Record<"prefixes" | "aws" | "oracle", (data: any) => unknown[]> = {
  /** Google's way of writing it, which nearly everybody copied. */
  prefixes: (data) => data.prefixes.map((p: Prefix) => p.ipv4Prefix || p.ipv6Prefix),
  aws: (data) => [
    ...data.prefixes.map((p: { ip_prefix: string }) => p.ip_prefix),
    ...data.ipv6_prefixes.map((p: { ipv6_prefix: string }) => p.ipv6_prefix),
  ],
  oracle: (data) => data.regions.flatMap((r: { cidrs: { cidr: string }[] }) => r.cidrs.map((c) => c.cidr)),
};

async function readNetworks(networks: unknown[]): Promise<Spans> {
  const spans = noSpans();
  for (let i = 0; i < networks.length; i += AT_ONCE) {
    for (const network of networks.slice(i, i + AT_ONCE)) addNetwork(spans, network);
    await othersFirst();
  }
  return joined(spans);
}

const AT_ONCE = 2000;
const LINE_END = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
const COMMENT = new RegExp(`[;#,]|${SPACE}`);

/** Lines, some at a time: splitting 27 MB in one go would hold the server up. */
function* someLines(text: string): Generator<string[]> {
  let lines: string[] = [];
  for (let start = 0; start < text.length; ) {
    const found = text.indexOf("\n", start);
    const end = found < 0 ? text.length : found;
    lines.push(text.slice(start, end));
    start = end + 1;
    if (lines.length === AT_ONCE) {
      yield lines;
      lines = [];
    }
  }
  yield lines;
}

/** One address or network a line; a CSV's first column; more after a ; # or , is left out. */
async function readLines(text: string): Promise<Spans> {
  const spans = noSpans();
  for (const lines of someLines(text)) {
    for (const line of lines.flatMap((line) => line.split(LINE_END))) {
      const [network = ""] = trimmed(line).split(COMMENT, 1);
      if (/^\d/.test(network) || network.includes(":")) addNetwork(spans, network);
    }
    await othersFirst();
  }
  return joined(spans);
}

/** ip-location-db's files: first and last address as whole numbers, and then whose they are. */
async function readNumbers(text: string, isWanted: (rest: string[]) => boolean): Promise<Spans> {
  const spans = noSpans();
  for (const lines of someLines(text)) {
    for (const line of lines) {
      const [first = "", last = "", ...rest] = csvRow(line);
      if (!rest.length) continue;
      if (!/^\d{1,39}$/.test(first) || !/^\d{1,39}$/.test(last)) throw new Error("not a file of numbers");
      if (!isWanted(rest)) continue;
      if (Number(last) < 2 ** 32) spans[4].push([Number(first), Number(last)]);
      else spans[6].push([BigInt(first) >> 64n, BigInt(last) >> 64n]);
    }
    await othersFirst();
  }
  return joined(spans);
}

function csvRow(line: string): string[] {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!text.includes('"')) return text.split(",");
  return [...text.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain ?? "");
}
