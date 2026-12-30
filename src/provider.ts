/** Asking the check's provider whether it was passed. */
import { providers } from "./data.js";
import type { Settings } from "./settings.js";

export interface Provider {
  script: string;
  css_class: string;
  field: string;
  verify_url: string;
  hosts: string[];
}

export type Ask = (url: string, fields: Record<string, string>) => Promise<unknown>;

export const aboutProvider = ({ provider }: Pick<Settings, "provider">): Provider => providers[provider];

export const askProvider: Ask = async (url, fields) => {
  const answer = await fetch(url, { method: "POST", body: new URLSearchParams(fields), signal: AbortSignal.timeout(5_000), redirect: "error" });
  return answer.json();
};

/** true if the provider says so, or can't be asked: a person must always be able to go on.
 *  The visitor's address isn't sent along. None of them needs it. */
export async function verify(settings: Settings, token: string, ask: Ask): Promise<boolean> {
  if (!token || token.length > 8192) return false;
  let passed: boolean;
  let errors: unknown;
  try {
    const answer = (await ask(aboutProvider(settings).verify_url, { secret: settings.secretKey, response: token })) as Record<string, unknown>;
    if (typeof answer !== "object" || typeof answer["success"] !== "boolean") throw new Error("an odd answer");
    passed = answer["success"];
    errors = answer["error-codes"];
  } catch (error) {
    settings.log.warn(`scraper-check: ${settings.provider} could not check a visitor (${(error as Error)?.name}); letting them through`);
    return true;
  }
  if (!passed && Array.isArray(errors) && errors.some((code) => String(code).includes("secret"))) {
    settings.log.error("scraper-check: secretKey is wrong, so everybody who answers the check gets through");
    return true;
  }
  return passed;
}
