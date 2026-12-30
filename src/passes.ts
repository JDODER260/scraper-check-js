/** Remembering who passed: a signed cookie. v1.<id>.<until>.<signature>, the same in every language's version. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const COOKIE = "scraper_check_pass";
const SHAPE = /^(v1\.([0-9a-f]{16})\.([0-9]{1,12}))\.([0-9a-f]{64})$/;

function signature(secret: string, text: string): Buffer {
  const key = createHash("sha256").update(`scraper-check pass v1:${secret}`).digest();
  return createHmac("sha256", key).update(text).digest();
}

export function makePass(secret: string, until: number, id = randomBytes(8).toString("hex")): string {
  const text = `v1.${id}.${Math.floor(until)}`;
  return `${text}.${signature(secret, text).toString("hex")}`;
}

/** What tells this pass from others, or "" for one that is no good or has run out. */
export function readPass(secret: string, cookie: string, now: number): string {
  const [, text, id, until, signed] = SHAPE.exec(cookie) ?? [];
  if (!text || !id || !until || !signed || !secret) return "";
  return timingSafeEqual(signature(secret, text), Buffer.from(signed, "hex")) && now < Number(until) ? id : "";
}

export function passHeader(value: string, seconds: number, https: boolean): string {
  return `${COOKIE}=${value}; Path=/; Max-Age=${Math.floor(seconds)}; HttpOnly; SameSite=Lax${https ? "; Secure" : ""}`;
}
