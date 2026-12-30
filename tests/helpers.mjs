import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ScraperCheck } from "../dist/esm/index.js";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
export const CASES = JSON.parse(readFileSync(here("conformance.json"), "utf8"));
export const LISTS = here("test-lists.bin");
export const [HOME, CLOUD, GOOGLE] = ["8.20.30.40", "3.10.20.30", "66.249.64.5"]; // made-up visitors, in test-lists.bin
export const HUMAN = "/are-you-human/";
export const BROWSER = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Mode": "navigate",
};
export const FORM = { "Content-Type": "application/x-www-form-urlencoded" };
export const quiet = { warn() {}, error() {} };

export const folder = () => mkdtempSync(join(tmpdir(), "scraper-check-"));

export const make = (settings = {}, parts = {}) =>
  new ScraperCheck(
    { siteKey: "site-key", secretKey: "secret-key", listsFile: LISTS, addressHeader: "X-Real-IP", log: quiet, ...settings },
    { ask: async (_, fields) => ({ success: fields.response === "good" }), ...parts },
  );

export function visit(address = HOME, target = "/some-page/", { method = "GET", https = true, form, headers = {}, ...more } = {}) {
  const sent = { ...BROWSER, "X-Real-IP": address, ...(form && FORM), ...headers };
  const body = Buffer.from(new URLSearchParams(form ?? {}).toString());
  return { method: form ? "POST" : method, target, https, remote: "127.0.0.1", headers: sent, native: {}, body: async (most) => body.subarray(0, most), ...more };
}

export const passing = (check, address = CLOUD, form = {}) => check.check(visit(address, HUMAN, { form: { "cf-turnstile-response": "good", ...form } }));
export const header = (answer, name) => answer.headers.find(([key]) => key === name)?.[1];
export const cookieOf = (answer) => header(answer, "Set-Cookie").split(";")[0];
