/** Piles of networks as joined ranges of numbers, and looking an address up in them. */
import { type Address, parseNetwork } from "./ip.js";

/** [first, last] pairs. IPv6 is kept as /64 networks, which is all anybody needs to tell visitors apart. */
export interface Spans {
  4: [number, number][];
  6: [bigint, bigint][];
}

export const noSpans = (): Spans => ({ 4: [], 6: [] });

export function addNetwork(spans: Spans, text: unknown): void {
  const network = parseNetwork(text);
  if (network?.version === 4) spans[4].push([network.first, network.last]);
  else if (network) spans[6].push([network.first >> 64n, network.last >> 64n]);
}

/** Sorted, with the ones that touch or overlap made into one. */
export function joined(spans: Spans): Spans {
  return { 4: join(sorted4(spans[4]), 1), 6: join(sorted6(spans[6]), 1n) };
}

export function spansOf(networks: Iterable<unknown>): Spans {
  const spans = noSpans();
  for (const text of networks) addNetwork(spans, text);
  return joined(spans);
}

/** Half a million of them come by. A typed array sorts those without holding a server up. */
function sorted4(rows: [number, number][]): [number, number][] {
  const both = new BigUint64Array(rows.length);
  const halves = new Uint32Array(both.buffer);
  const high = new Uint8Array(new Uint16Array([1]).buffer)[0]; // 1 where the higher half of a number comes second
  const [first, last] = high ? [1, 0] : [0, 1];
  rows.forEach((row, i) => {
    halves[2 * i + first] = row[0];
    halves[2 * i + last] = row[1];
  });
  both.sort();
  return rows.map((_, i) => [halves[2 * i + first] as number, halves[2 * i + last] as number]);
}

function sorted6(rows: [bigint, bigint][]): [bigint, bigint][] {
  return [...rows].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function join<N extends number | bigint>(rows: [N, N][], one: N): [N, N][] {
  const found: [N, N][] = [];
  let end: [N, N] | undefined;
  for (const [first, last] of rows) {
    if (end && first <= ((end[1] as number) + (one as number) as N)) {
      if (last > end[1]) end[1] = last;
    } else {
      end = [first, last];
      found.push(end);
    }
  }
  return found;
}

/** Firsts and lasts side by side, as they are in the lists file. */
export interface Sides<N> {
  firsts: ArrayLike<N>;
  lasts: ArrayLike<N>;
}

/** One group of a lists file, or the networks of a setting. */
export class Ranges {
  constructor(
    readonly v4: Sides<number>,
    readonly v6: Sides<bigint>,
  ) {}

  static of(networks: Iterable<unknown>): Ranges {
    const spans = spansOf(networks);
    const sides = <N>(rows: [N, N][]) => ({ firsts: rows.map((row) => row[0]), lasts: rows.map((row) => row[1]) });
    return new Ranges(sides(spans[4]), sides(spans[6]));
  }

  /** Whether there is anything in it, for one version or for either. */
  any(version?: 4 | 6): boolean {
    return (version !== 6 && this.v4.firsts.length > 0) || (version !== 4 && this.v6.firsts.length > 0);
  }

  has(address: Address): boolean {
    return address.version === 4 ? isInside(this.v4, address.number) : isInside(this.v6, address.number >> 64n);
  }
}

function isInside<N extends number | bigint>({ firsts, lasts }: Sides<N>, number: N): boolean {
  let low = 0;
  let high = firsts.length; // the first range that begins after the number
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((firsts[middle] as N) <= number) low = middle + 1;
    else high = middle;
  }
  return low > 0 && number <= (lasts[low - 1] as N);
}
