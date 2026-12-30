/** Internet addresses as numbers: IPv4 as a number, IPv6 as a bigint. Read as strictly as Python's ipaddress does. */
import { isIPv6 } from "node:net";

import { networks } from "./data.js";

export type Address = { version: 4; number: number; text: string } | { version: 6; number: bigint; text: string };

/** Lowest and highest address of a network. */
export type Network = { version: 4; first: number; last: number } | { version: 6; first: bigint; last: bigint };

/** What Python calls white space. JavaScript's own trim() counts a few characters differently. */
export const SPACE = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const AROUND = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
const IPV4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;
const ALL_IPV4 = 2 ** 32 - 1;
const ALL_IPV6 = 2n ** 128n - 1n;

export function trimmed(text: string): string {
  return text.replace(AROUND, "");
}

function ipv4(text: string): number | null {
  const found = IPV4.exec(text);
  if (!found) return null;
  const [a, b, c, d] = [Number(found[1]), Number(found[2]), Number(found[3]), Number(found[4])];
  return a > 255 || b > 255 || c > 255 || d > 255 ? null : a * 2 ** 24 + b * 2 ** 16 + c * 2 ** 8 + d;
}

function ipv6(text: string): bigint | null {
  const plain = text.replace(/%[^%/]+$/, ""); // fe80::1%eth0: which network card it is on
  if (!isIPv6(plain) || plain.includes("%")) return null;
  const last = plain.lastIndexOf(":") + 1;
  const dotted = ipv4(plain.slice(last));
  const written = dotted === null ? plain : `${plain.slice(0, last)}${(dotted >>> 16).toString(16)}:${(dotted & 0xffff).toString(16)}`;
  const [left = [], right = []] = written.split("::").map((side) => (side ? side.split(":") : []));
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return BigInt(`0x${groups.map((group) => group.padStart(4, "0")).join("")}`);
}

export function writeIPv4(number: number): string {
  return [number >>> 24, (number >>> 16) & 255, (number >>> 8) & 255, number & 255].join(".");
}

export function writeIPv6(number: bigint): string {
  const groups = Array.from({ length: 8 }, (_, i) => ((number >> BigInt(112 - 16 * i)) & 0xffffn).toString(16));
  const zeros = groups.join(":").match(/\b0(?::0)+\b/g) ?? [];
  const longest = zeros.reduce((most, run) => (run.length > most.length ? run : most), "");
  if (!longest) return groups.join(":");
  return `:${groups.join(":")}:`.replace(`:${longest}:`, "::").replace(/^:(?!:)|(?<!:):$/g, "");
}

/** The address, or null if it isn't one. An IPv4 one dressed as IPv6 (::ffff:192.0.2.1) is undressed. */
export function parseAddress(text: unknown): Address | null {
  if (typeof text !== "string") return null;
  const plain = trimmed(text);
  const short = ipv4(plain);
  if (short !== null) return { version: 4, number: short, text: plain };
  const long = ipv6(plain);
  if (long === null) return null;
  if (long >> 32n === 0xffffn) {
    const number = Number(long & 0xffffffffn);
    return { version: 4, number, text: writeIPv4(number) };
  }
  return { version: 6, number: long, text: writeIPv6(long) };
}

/** "24", "255.255.255.0" or "0.0.0.255": how many addresses follow the first one. */
function sizeOfIPv4(mask: string): number | null {
  if (/^\d+$/.test(mask)) return Number(mask) <= 32 ? 2 ** (32 - Number(mask)) - 1 : null;
  const number = ipv4(mask);
  if (number === null) return null;
  const isPowerOfTwo = (n: number) => Number.isInteger(Math.log2(n));
  if (number === 0) return ALL_IPV4;
  if (isPowerOfTwo(ALL_IPV4 - number + 1)) return ALL_IPV4 - number;
  return isPowerOfTwo(number + 1) ? number : null;
}

/** An address, or a network such as 192.0.2.0/24. Null if it is neither. */
export function parseNetwork(text: unknown): Network | null {
  if (typeof text !== "string") return null;
  const [start = "", mask, more] = trimmed(text).split("/");
  if (more !== undefined) return null;
  const short = ipv4(start);
  if (short !== null) {
    const size = mask === undefined ? 0 : sizeOfIPv4(mask);
    if (size === null) return null;
    const first = short - (short % (size + 1));
    return { version: 4, first, last: first + size };
  }
  const long = ipv6(start);
  if (long === null || (mask !== undefined && !(/^\d+$/.test(mask) && Number(mask) <= 128))) return null;
  const size = ALL_IPV6 >> BigInt(mask ?? 128);
  const first = long & (ALL_IPV6 ^ size);
  return { version: 6, first, last: first | size };
}

const PRIVATE = networks.local.map((text) => parseNetwork(text));
const NOT_PRIVATE = networks.local_except.map((text) => parseNetwork(text));

const isIn = (all: (Network | null)[], address: Address) =>
  all.some((one) => one?.version === address.version && one.first <= address.number && address.number <= one.last);

/** This computer or a private network: the proxy beside the site, a deploy's own look, tests. */
export function isLocal(address: Address): boolean {
  return isIn(PRIVATE, address) && !isIn(NOT_PRIVATE, address);
}

const homeOf = (address: Address & { version: 6 }) => `${writeIPv6((address.number >> 64n) << 64n)}/64`;

/** How somebody is written down: by the address, or for IPv6 by its /64, which is one home or one server. */
export function nameOf(address: Address): string {
  return address.version === 4 ? address.text : homeOf(address);
}

