// The cases every language's version answers alike. django-scraper-check gave the answers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";

import { cspWithCheck, policyWithCheck, readPolicy } from "../dist/esm/csp.js";
import { names as packaged } from "../dist/esm/data.js";
import { isLocal, parseAddress } from "../dist/esm/ip.js";
import { checkedNames } from "../dist/esm/names.js";
import { contactLink, language, nextPath } from "../dist/esm/page.js";
import { COOKIE, makePass, readPass } from "../dist/esm/passes.js";
import { readSource } from "../dist/esm/sources.js";
import { isHidden, mostlyWithout } from "../dist/esm/watch.js";
import { CASES, LISTS, make } from "./helpers.mjs";

const done = new Set(["about", "base_settings"]);
function cases(part) {
  done.add(part);
  const found = Array.isArray(CASES[part]) ? CASES[part] : Object.entries(CASES[part]);
  assert.ok(found.length);
  return found;
}
after(() => assert.deepEqual(Object.keys(CASES).filter((part) => !done.has(part)), [], "cases nobody ran"));

/** site_key is siteKey here. */
const camel = (settings) => Object.fromEntries(Object.entries(settings).map(([name, value]) => [name.replace(/_(\w)/g, (_, c) => c.toUpperCase()), value]));
function settingsOf(given, more = {}) {
  const settings = camel({ ...CASES.base_settings, ...given, ...more });
  if (settings.listsFile) settings.listsFile = LISTS;
  return settings;
}

test("who is asked", async (t) => {
  for (const one of cases("why")) {
    await t.test(one.name, async () => {
      let asked = [];
      const check = make({ ...settingsOf(one.settings), signedIn: (native) => native.signed_in, onAsked: (_, why) => asked.push(why) });
      for (const [i, step] of one.steps.entries()) {
        const cookies = { ...step.cookies };
        if (step.pass) cookies[COOKIE] = makePass("secret-key", 99999999999, createHash("sha256").update(step.pass).digest("hex").slice(0, 16));
        const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
        asked = [];
        const answer = await check.check({ method: step.method, target: step.path, https: step.https, remote: step.remote, headers: { ...step.headers, cookie }, native: step });
        assert.equal(asked[0] ?? null, step.why, `step ${i}`);
        assert.equal(answer !== null, step.why !== null, `step ${i}`);
      }
    });
  }
});

test("whose address", async () => {
  for (const one of cases("visitor")) {
    const check = make(settingsOf(one.settings, { address_header: one.address_header }));
    assert.equal(await check.visitor({ method: "GET", target: "/", remote: one.remote, headers: one.headers, native: {} }), one.visitor, JSON.stringify(one));
  }
});

test("reading the lists", async () => {
  for (const one of cases("reading")) {
    const found = await readSource(one.format, one.text, { homeCountries: ["US"], names: checkedNames(packaged) });
    const written = Object.fromEntries(Object.entries(found).map(([version, rows]) => [version, rows.map((row) => row.map(String))]));
    assert.deepEqual(written, one.spans, one.format);
  }
});

test("the small ones", () => {
  for (const [path, hidden] of cases("hidden")) assert.equal(isHidden(path), hidden, path);
  for (const [text, local] of cases("local")) assert.equal(isLocal(parseAddress(text)), local, text);
  for (const [text, parsed] of cases("parse")) assert.equal(parseAddress(text)?.text ?? null, parsed, text);
  for (const [text, link] of cases("contact")) assert.deepEqual(contactLink(text), link, text);
  for (const one of cases("mostly_without")) assert.equal(mostlyWithout(one.without, one.kept, one.seconds), one.program, JSON.stringify(one));
  for (const one of cases("csp")) {
    assert.deepEqual(policyWithCheck(readPolicy(one.before)), one.after, one.before);
    assert.deepEqual(readPolicy(cspWithCheck(one.before)), one.after, one.before);
  }
  for (const one of cases("pass")) assert.equal(readPass(one.secret, one.cookie, one.now), one.id, one.cookie);
  for (const [text, path] of cases("next")) assert.equal(nextPath(text), path, text);
  for (const [text, tag] of cases("language")) assert.equal(language(text), tag, text);
});

test("names", () => {
  for (const one of cases("names")) {
    const read = () => checkedNames(structuredClone(one.names ?? packaged));
    if (one.ok) read();
    else assert.throws(read, one.what);
  }
});
