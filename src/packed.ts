/** The lists file: "ADDRLST1", the length of a JSON head, the head, then every range as plain numbers.
 *  All versions of scraper-check, in every language, read and write the same file. */
import { randomBytes } from "node:crypto";
import { type FileHandle, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { endianness } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { networks } from "./data.js";
import { Ranges, type Spans } from "./spans.js";

export type Group = "cloud" | "scrapers" | "vpn" | "home" | "search" | "cloudflare" | "monitors" | "relay";
export type Lists = Record<Group, Ranges>;

/** The file is read by position, so this order never changes. */
export const GROUPS = networks.groups as Group[];
const MAGIC = Buffer.from("ADDRLST1");
const START = MAGIC.length + 4;

interface Head {
  built: number;
  counts: Record<string, number>;
}

/** Another file beside the lists: "addresses.bin" and ".updating" make "addresses.updating". */
export function beside(path: string, ending: string): string {
  return join(dirname(path), basename(path, extname(path)) + ending);
}

/** Written beside the old file and then swapped in, so nobody ever reads half of it. */
export async function writeWhole(path: string, content: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const part = beside(path, `.${process.pid}-${randomBytes(4).toString("hex")}.part`);
  try {
    await writeFile(part, content);
    await swapIn(part, path);
  } catch (error) {
    await unlink(part).catch(() => undefined);
    throw error;
  }
}

/** Windows refuses while somebody else is just reading the old file. */
async function swapIn(part: string, path: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(part, path);
    } catch (error) {
      if (tries === 10 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await wait(100);
    }
  }
}

/** The file is little-endian, as nearly every computer is. Turns the bytes round on the few that aren't. */
function turned(numbers: ArrayBufferLike, size: 4 | 8): Buffer {
  const bytes = Buffer.from(numbers);
  if (endianness() === "LE") return bytes;
  return size === 4 ? bytes.swap32() : bytes.swap64();
}

export async function saveLists(
  path: string,
  groups: Partial<Record<Group, Spans>>,
  { sources = {}, built }: { sources?: Record<string, number>; built?: number } = {},
): Promise<void> {
  const counts: Record<string, number> = {};
  const body: Buffer[] = [];
  for (const group of GROUPS) {
    const { 4: short, 6: long } = groups[group] ?? { 4: [], 6: [] };
    counts[`${group}.4`] = short.length;
    counts[`${group}.6`] = long.length;
    for (const side of [0, 1] as const) body.push(turned(Uint32Array.from(short, (row) => row[side]).buffer, 4));
    for (const side of [0, 1] as const) body.push(turned(BigUint64Array.from(long, (row) => row[side]).buffer, 8));
  }
  const head = Buffer.from(JSON.stringify({ built: Math.floor(built ?? Date.now() / 1000), sources, counts }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(head.length);
  await writeWhole(path, Buffer.concat([MAGIC, length, head, ...body]));
}

/** The bytes have memory of their own, so that numbers can lie in it. */
async function readPart(file: FileHandle, position: number, length: number): Promise<Buffer<ArrayBuffer>> {
  const { size } = await file.stat();
  if (position + length > size) throw new Error("half a file");
  const bytes = Buffer.from(new ArrayBuffer(length));
  for (let done = 0; done < length; ) {
    const { bytesRead } = await file.read(bytes, done, length - done, position + done);
    if (!bytesRead) throw new Error("half a file");
    done += bytesRead;
  }
  return bytes;
}

async function readHead(file: FileHandle): Promise<{ head: Head; end: number }> {
  const start = await readPart(file, 0, START);
  if (!start.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("not an address list");
  const length = start.readUInt32LE(MAGIC.length);
  const head = JSON.parse((await readPart(file, START, length)).toString("utf8")) as Partial<Head> | null;
  if (typeof head?.built !== "number" || typeof head.counts !== "object" || !head.counts) throw new Error("not an address list");
  return { head: head as Head, end: START + length };
}

/** When a file's lists were made, in seconds; 0 if there is no good file there. */
export async function builtAt(path: string): Promise<number> {
  const file = await open(path).catch(() => null);
  if (!file) return 0;
  try {
    return Math.floor((await readHead(file)).head.built);
  } catch {
    return 0;
  } finally {
    await file.close();
  }
}

/** Every group of a lists file. A short or odd file is an error. */
export async function readLists(path: string): Promise<{ lists: Lists; built: number }> {
  const file = await open(path);
  try {
    const { head, end } = await readHead(file);
    const count = (key: string): number => {
      const n = head.counts[key] ?? 0;
      if (!Number.isSafeInteger(n) || n < 0) throw new Error("not an address list");
      return n;
    };
    const lists: Partial<Lists> = {};
    let at = end;
    const take = async (n: number, size: 4 | 8) => {
      const { buffer } = await readPart(file, at, n * size);
      at += n * size;
      return turned(buffer, size).buffer as ArrayBuffer;
    };
    const take4 = async (n: number) => new Uint32Array(await take(n, 4));
    const take6 = async (n: number) => new BigUint64Array(await take(n, 8));
    for (const group of GROUPS) {
      const [short, long] = [count(`${group}.4`), count(`${group}.6`)];
      const v4 = { firsts: await take4(short), lasts: await take4(short) };
      const v6 = { firsts: await take6(long), lasts: await take6(long) };
      lists[group] = new Ranges(v4, v6);
    }
    return { lists: lists as Lists, built: Math.floor(head.built) };
  } finally {
    await file.close();
  }
}
