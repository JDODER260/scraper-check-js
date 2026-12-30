/** Letting the check's box through a site's Content-Security-Policy, on the check page only. */
import { providers } from "./data.js";
import type { ProviderName } from "./settings.js";

export type Policy = Record<string, string[]>;

export function readPolicy(policy: string): Policy {
  const found = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name && !found.has(name.toLowerCase())) found.set(name.toLowerCase(), values);
  }
  return Object.fromEntries(found);
}

/** The same policy, with the provider's scripts and frames let in.
 *
 *  A policy without script-src (or frame-src) goes by a broader one, so that is copied first: a script-src with nothing but
 *  the provider in it would shut the site's own scripts out. */
export function policyWithCheck(policy: Policy, provider: ProviderName = "turnstile"): Policy {
  const { hosts } = providers[provider];
  const letIn = (values: string[]) => {
    const kept = values.filter((value) => value !== "'none'");
    return [...kept, ...hosts.filter((host) => !kept.includes(host))];
  };
  const changed: Policy = { ...policy };
  for (const [name, ...broader] of [["script-src", "default-src"], ["frame-src", "child-src", "default-src"]] as [string, ...string[]][]) {
    const found = [name, ...broader].map((one) => policy[one]).find((values) => values !== undefined);
    if (found) changed[name] = letIn(found); // else nothing is shut out, so there is nothing to let in
  }
  if (policy["script-src-elem"]) changed["script-src-elem"] = letIn(policy["script-src-elem"]);
  return changed;
}

/** The same for a header as it is sent. It may hold several policies, with commas between them. */
export function cspWithCheck(header: string, provider: ProviderName = "turnstile"): string {
  return header
    .split(",")
    .filter((one) => one.trim())
    .map((one) => Object.entries(policyWithCheck(readPolicy(one), provider)).map(([name, values]) => [name, ...values].join(" ")).join("; "))
    .join(", ");
}
