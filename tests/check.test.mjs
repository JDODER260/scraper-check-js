// Passing the check, the page itself, forged things, and everything that breaks.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { MemoryStore, Refused, RedisStore, runCommand, SettingsError } from "../dist/esm/index.js";
import { parseAddress } from "../dist/esm/ip.js";
import { saveLists } from "../dist/esm/packed.js";
import { spansOf } from "../dist/esm/spans.js";
import { download } from "../dist/esm/updating.js";
import { CLOUD, cookieOf, folder, GOOGLE, header, HOME, HUMAN, LISTS, make, passing, visit } from "./helpers.mjs";

const bad = () => {
  throw new Error("down");
};

describe("passing", () => {
  test("asked, passed, and not asked again", async () => {
    const told = [];
    const check = make({ onAsked: (_, why) => told.push(["asked", why]), onPassed: (_, why) => told.push(["passed", why]) });
    const asked = await check.check(visit(CLOUD, "/shop/?a=1&b=2"));
    assert.deepEqual([asked.status, asked.asking], [403, true]);
    assert.match(asked.body, /name="next" value="\/shop\/\?a=1&amp;b=2"/);
    assert.match(header(asked, "Cache-Control"), /no-store/);
    assert.equal(header(asked, "X-Robots-Tag"), "noindex, nofollow");
    assert.equal(header(asked, "Content-Length"), String(Buffer.byteLength(asked.body)));
    const passed = await passing(check, CLOUD, { next: "/shop/?a=1&b=2", why: "cloud" });
    assert.deepEqual([passed.status, header(passed, "Location")], [303, "/shop/?a=1&b=2"]);
    for (const part of ["Path=/", "Max-Age=43200", "HttpOnly", "SameSite=Lax", "Secure"]) assert.ok(header(passed, "Set-Cookie").includes(part), part);
    assert.equal(await check.check(visit(CLOUD, "/x", { headers: { cookie: cookieOf(passed) } })), null);
    assert.ok(await check.check(visit(CLOUD)));
    assert.deepEqual(told, [["asked", "cloud"], ["passed", "cloud"], ["asked", "cloud"]]);
    assert.deepEqual(Object.values(await check.watcher.totals(1)), [{ cloud: 2, passed: 1, "ok-cloud": 1 }]);
  });

  test("a pass runs out, and belongs to its key", async () => {
    let now = 1_800_000_000;
    const check = make({}, { clock: () => now });
    const cookie = cookieOf(await passing(check));
    const comes = (one, given = cookie) => one.check(visit(CLOUD, "/x", { headers: { cookie: given } }));
    now += 12 * 3600 - 1;
    assert.equal(await comes(check), null);
    now += 1;
    assert.ok(await comes(check));
    assert.ok(await comes(make({ secretKey: "another" }), cookieOf(await passing(check))));
    assert.ok(await comes(check, `scraper_check_pass=v1.0123456789abcdef.99999999999.${"0".repeat(64)}`));
  });

  test("not passed", async () => {
    for (const token of ["bad", "", "x".repeat(8193)]) {
      const answer = await passing(make(), CLOUD, { "cf-turnstile-response": token, next: "/a", why: "cloud" });
      assert.deepEqual([answer.status, header(answer, "Set-Cookie")], [403, undefined]);
      assert.match(answer.body, /class="error"/);
      assert.match(answer.body, /value="\/a"/);
    }
  });

  test("the form can be junk", async () => {
    const form = "application/x-www-form-urlencoded";
    for (const [body, kind] of [["\xff\xfe=%zz&&&", form], ["a=1&".repeat(30_000), form], ['{"cf-turnstile-response":"good"}', "application/json"], ["", ""]]) {
      const bytes = Buffer.from(body, "latin1");
      const answer = await make().check(visit(CLOUD, HUMAN, { method: "POST", headers: { "Content-Type": kind }, body: async (most) => bytes.subarray(0, most) }));
      assert.equal(answer.status, 403);
    }
    assert.equal((await make().check(visit(CLOUD, HUMAN, { method: "POST", body: undefined }))).status, 403);
    const read = await make().check(visit(CLOUD, HUMAN, { method: "POST", body: async () => ({ "cf-turnstile-response": "good", next: ["/a", "/b"] }) }));
    assert.deepEqual([read.status, header(read, "Location")], [303, "/"]);
  });

  test("only ever on to this site", async () => {
    for (const there of ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/a\r\nSet-Cookie: x=1"]) {
      assert.equal(header(await passing(make(), CLOUD, { next: there }), "Location"), "/");
    }
    assert.equal(header(await passing(make(), CLOUD, { next: "/café?q=%26 x" }), "Location"), "/caf%C3%A9?q=%26%20x");
    assert.equal(header(await passing(make(), CLOUD, { next: "/\ud800" }), "Location"), "/%EF%BF%BD");
  });

  test("everything is escaped", async () => {
    const nasty = "\"><script>alert(1)</script>'";
    const answer = await make({ siteKey: nasty, contact: `/contact/${nasty.replace(" ", "")}` }).check(visit(CLOUD, `${HUMAN}?next=/x${nasty}`));
    assert.equal(answer.status, 200);
    assert.doesNotMatch(answer.body, /<script>alert|style=/);
    assert.doesNotMatch((await passing(make(), CLOUD, { why: "nonsense", "cf-turnstile-response": "bad" })).body, /nonsense/);
    assert.equal(header(await passing(make(), CLOUD, { why: "constructor" }), "Location"), "/");
  });

  test("the page on its own", async () => {
    const check = make({ contact: "help@shop.example" });
    const german = await check.check(visit(HOME, HUMAN, { headers: { "Accept-Language": "de-AT" } }));
    assert.match(german.body, /<html lang="de">/);
    assert.match(german.body, /mailto:help@shop\.example/);
    const head = await check.check(visit(HOME, HUMAN, { method: "HEAD" }));
    assert.ok(head.body === "" && Number(header(head, "Content-Length")) > 500);
    assert.equal((await check.check(visit(HOME, HUMAN, { method: "PUT" }))).status, 405);
    const css = await check.check(visit(CLOUD, `${HUMAN}style.css`));
    assert.deepEqual([css.status, header(css, "Content-Type")], [200, "text/css; charset=utf-8"]);
    const off = await make({ enabled: false }).check(visit(HOME, `${HUMAN}?next=/a`));
    assert.deepEqual([off.status, header(off, "Location")], [303, "/a"]);
    assert.match((await check.check(visit(CLOUD, "/", { nonce: "abc" }))).body, /<script [^>]*nonce="abc"/);
  });

  test("a page of your own, another provider, a prefix", async () => {
    const check = make({ provider: "hcaptcha", template: (page) => `<b>${page.provider.css_class} ${page.why}</b>` });
    assert.equal((await check.check(visit(CLOUD))).body, "<b>h-captcha cloud</b>");
    assert.match((await make().check(visit(CLOUD, "/shop/item", { prefix: "/shop" }))).body, /action="\/shop\/are-you-human\/"/);
    assert.equal((await make().check(visit(CLOUD, "/shop/are-you-human/", { prefix: "/shop" }))).status, 200);
  });
});

describe("the watcher", () => {
  test("hidden files are remembered until somebody passes", async () => {
    const check = make();
    const who = parseAddress(HOME);
    assert.ok(await check.check(visit(HOME, "/.env")));
    assert.ok(await check.check(visit(HOME, "/")));
    const kept = await check.watcher.keptAbout(who);
    assert.ok(kept[`scraper_check:watched:${HOME}`]);
    assert.doesNotMatch(JSON.stringify(kept), /\.env/);
    await passing(check, HOME);
    assert.equal(await check.check(visit(HOME, "/other")), null);
    await check.check(visit(HOME, "/.env"));
    assert.equal(await check.check(visit(HOME, "/third")), null);
    await check.watcher.forgetAbout(who);
    assert.deepEqual(await check.watcher.keptAbout(who), {});
    assert.equal(await make({ notHidden: ["/wp-login.php"] }).check(visit(HOME, "/WP-login.php")), null);
  });

  test("who never keeps the cookie", async () => {
    let now = 1_800_000_000;
    const check = make({ visitorCookie: "visitor" }, { clock: () => now });
    for (let i = 0; i < 6; i++) assert.equal(await check.check(visit(HOME, "/a")), null);
    now += 600;
    assert.ok(await check.check(visit(HOME, "/a")));
    now += 86_400 * 31;
    assert.equal(await check.check(visit(HOME, "/b", { headers: { cookie: "visitor=1" } })), null);
  });

  test("files aren't pages, and only watching asks nobody", async () => {
    const check = make({ staticPaths: ["/static/"] });
    for (let i = 0; i < 100; i++) assert.equal(await check.check(visit(HOME, `/static/${i}.js`)), null);
    const told = [];
    assert.equal(await make({ onlyWatch: true, onAsked: (_, why) => told.push(why) }).check(visit(CLOUD)), null);
    assert.deepEqual(told, ["cloud"]);
  });
});

test("forged headers", async () => {
  const check = make();
  assert.ok(await check.check(visit(CLOUD, "/", { headers: { "CF-Connecting-IP": GOOGLE } })));
  assert.equal(await check.visitor(visit(HOME, "/", { headers: { "X-Real-IP": [GOOGLE, CLOUD] } })), CLOUD);
  assert.equal(await check.visitor(visit(GOOGLE, "/", { remote: CLOUD })), CLOUD);
  const agent = `Mozilla/5.0 Chrome/${"9".repeat(6000)}`;
  assert.ok(await check.check(visit(HOME, "/", { headers: { "User-Agent": agent, "Sec-Fetch-Mode": undefined } })));
  const cookieFor = async (more) => header(await passing2(check, more), "Set-Cookie");
  assert.match(await cookieFor({ https: false, headers: { "X-Forwarded-Proto": "http, https" } }), /Secure/);
  assert.doesNotMatch(await cookieFor({ https: false, remote: CLOUD, headers: { "X-Forwarded-Proto": "https" } }), /Secure/);
});
const passing2 = (check, more) => check.check(visit(CLOUD, HUMAN, { form: { "cf-turnstile-response": "good" }, ...more }));

describe("whatever breaks, the visitor gets the page they came for", () => {
  test("the store", async () => {
    const hung = () => new Promise(() => {});
    for (const does of [bad, async () => bad(), hung]) {
      const check = make({ store: { add: does, incr: does, get: does, set: does, delete: does } });
      assert.equal(await check.check(visit(CLOUD)), null);
      const start = performance.now();
      for (let i = 0; i < 50; i++) assert.equal(await check.check(visit(CLOUD, `/${i}`)), null);
      assert.ok(performance.now() - start < 500, "they don't all wait for it");
      assert.equal((await passing(check)).status, 303);
    }
  });

  test("your functions", async () => {
    assert.equal(await make({ signedIn: bad }).check(visit(CLOUD)), null);
    assert.equal(await make({ template: bad }).check(visit(CLOUD)), null);
    assert.ok(await make({ onAsked: async () => bad() }).check(visit(CLOUD)));
    assert.equal((await passing(make({ onPassed: bad }))).status, 303);
    assert.equal((await make({ template: bad }).check(visit(CLOUD, HUMAN))).status, 303);
  });

  test("the provider", async () => {
    for (const ask of [bad, async () => ({ success: false, "error-codes": ["invalid-input-secret"] }), async () => "what?", async () => null]) {
      assert.equal((await passing(make({}, { ask }))).status, 303);
    }
    const sent = [];
    await passing(make({}, { ask: async (url, fields) => (sent.push(url, fields), { success: true }) }));
    assert.deepEqual(sent, ["https://challenges.cloudflare.com/turnstile/v0/siteverify", { secret: "secret-key", response: "good" }]);
  });

  test("the lists", async () => {
    const file = join(folder(), "a.bin");
    const whole = readFileSync(LISTS);
    const nested = Buffer.concat([whole.subarray(0, 12), Buffer.alloc(200, "["), whole.subarray(212)]);
    for (const junk of [Buffer.alloc(0), Buffer.from("ADDRLST1"), whole.subarray(0, -1), Buffer.alloc(500, "x"), nested]) {
      writeFileSync(file, junk);
      assert.equal(await make({ listsFile: file }).check(visit(CLOUD)), null);
    }
    writeFileSync(file, whole);
    const check = make({ listsFile: file });
    assert.ok(await check.check(visit(CLOUD)));
    writeFileSync(file, whole.subarray(0, -9));
    await check.lists.lookNow();
    assert.ok(await check.check(visit(CLOUD)));
    await saveLists(file, { search: spansOf([GOOGLE]) }, { built: 5 });
    await check.lists.lookNow();
    assert.equal(await check.check(visit(CLOUD)), null);
  });
});

test("mistakes are said at the start", () => {
  const wrong = [
    { siteKeys: "x" }, { site_key: "x" }, { exemptPaths: "/api/" }, { exemptPaths: ["api"] }, { allowIps: ["1.2.3"] }, { provider: "x" },
    { provider: "constructor" }, { listsOn: ["x"] }, { listsOff: ["Googlebot"] }, { pagesAMinute: 0 }, { pagesAMinute: "60" }, { addressHeader: "X Real" },
    { store: {} }, { signedIn: 5 }, { humanPath: "/" }, { extraLists: { x: { group: "home", url: "https://x.example" } } }, { log: null },
  ];
  for (const one of wrong) assert.throws(() => make(one), SettingsError, JSON.stringify(one));
  assert.throws(() => make({ site_key: "x" }), /It is called "siteKey"/);
  assert.throws(() => make({ secretKey: 12345 }), (error) => !error.message.includes("12345"));
});

describe("stores", () => {
  /** Enough of Redis for both clients. */
  function redis() {
    const store = new MemoryStore();
    const call = async (command, ...args) => {
      assert.ok(args.every((arg) => typeof arg === "string"));
      if (command === "GET") return store.get(args[0]);
      if (command === "DEL") return store.delete(args[0]) ?? 1;
      if (command === "EVAL") return store.incr(args[2], Number(args[3]));
      if (args[2] === "NX") return store.add(args[0], args[1], Number(args[4])) ? "OK" : null;
      return store.set(args[0], args[1], Number(args[3])) ?? "OK";
    };
    return [{ call }, { sendCommand: ([command, ...args]) => call(command, ...args) }];
  }

  test("they work alike", async () => {
    for (const store of [new MemoryStore(), new RedisStore(redis()[0]), new RedisStore(redis()[1])]) {
      assert.deepEqual([await store.add("a", "1", 60), await store.add("a", "2", 60), await store.get("a"), await store.get("none")], [true, false, "1", null]);
      assert.deepEqual([await store.incr("n", 60), await store.incr("n", 60), await store.incr("n", 60)], [1, 2, 3]);
      await store.set("a", "3", 60);
      await store.delete("n");
      assert.deepEqual([await store.get("a"), await store.get("n")], ["3", null]);
    }
    assert.throws(() => new RedisStore({}), TypeError);
    const [client] = redis();
    const [one, two] = [1, 2].map(() => make({ store: new RedisStore(client) }));
    assert.ok(await one.check(visit(HOME, "/.env")));
    assert.ok(await two.check(visit(HOME, "/")));
  });

  test("memory runs out and stays small", () => {
    let now = 1_800_000_000;
    const store = new MemoryStore({ most: 100, clock: () => now });
    store.set("watched", "1", 86_400 * 30);
    for (let i = 0; i < 1000; i++) store.incr(`k${i}`, 60);
    assert.deepEqual([store.size, store.get("watched")], [101, "1"]);
    now += 60;
    assert.equal(store.get("k999"), null);
  });
});

describe("updating", () => {
  const google = JSON.stringify({ prefixes: [{ ipv4Prefix: "66.249.64.0/27" }], ipv6_prefixes: [], regions: [] });
  const rows = (n, row) => Array.from({ length: n }, (_, i) => row(i)).join("");
  /** Made-up downloads that are big enough to be believed. */
  const files = (changed = {}) => async (url) => {
    for (const [part, text] of Object.entries(changed)) if (url.includes(part)) return typeof text === "function" ? text() : text;
    if (url.includes("country-ipv4")) return "16777216,1300000000,US\n";
    if (url.includes("country-ipv6")) return rows(10_500, (i) => `${(0x2600n << 112n) + (BigInt(i) << 66n)},${(0x2600n << 112n) + (BigInt(i) << 66n) + 5n},US\n`);
    if (url.includes("asn-ipv4")) return rows(1100, (i) => `${2_000_000_000 + i * 600},${2_000_000_000 + i * 600 + 255},1,Hetzner Online GmbH\n`);
    return url.includes("json") ? google : "";
  };
  async function updated(changed) {
    const check = make({ listsFile: join(folder(), "new", "a.bin") }, { download: files(changed) });
    await check.updateLists();
    return check;
  }

  test("a good one is used at once", async () => {
    const check = await updated();
    assert.ok(check.lists.ready);
    assert.equal(await check.check(visit(GOOGLE)), null);
  });

  test("refused", async () => {
    const wide = (prefix) => JSON.stringify({ prefixes: [{ ipv4Prefix: prefix }] });
    const all = [{ googlebot: bad }, { "asn-ipv4": "" }, { "country-ipv4": "16777216,16777300,US\n" }, { gptbot: wide("0.0.0.0/1") }, { bingbot: wide("5.0.0.0/7") }];
    for (const changed of all) await assert.rejects(updated(changed), Refused, Object.keys(changed)[0]);
    await updated({ gptbot: bad });
  });

  test("only https, also after being sent on", async (t) => {
    for (const url of ["http://x.example/", "ftp://x.example/", "/etc/passwd"]) await assert.rejects(download(url));
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { location: "http://x.example/" } }));
    await assert.rejects(download("https://x.example/"), /only https/);
    assert.equal(fetch.mock.callCount(), 1);
  });

  test("by itself, and one at a time", async () => {
    const listsFile = join(folder(), "a.bin");
    const times = [];
    const get = files();
    const sites = [1, 2].map(() => make({ listsFile, autoUpdate: true }, { download: (url) => (times.push(url), get(url)) }));
    await Promise.all(sites.map((site) => site.check(visit(CLOUD))));
    for (let i = 0; i < 200 && !sites.some((site) => site.lists.ready); i++) await wait(25);
    assert.ok(sites.some((site) => site.lists.ready));
    assert.equal(times.length, new Set(times).size);
    assert.ok(!existsSync(join(listsFile, "..", "a.updating")));
  });
});

test("commands", async () => {
  Object.assign(process.env, { SCRAPER_CHECK_SITE_KEY: "a", SCRAPER_CHECK_SECRET_KEY: "b" });
  const run = async (...args) => {
    const said = [];
    return [await runCommand(["--lists-file", LISTS, ...args], (text) => said.push(text)), said.join("\n")];
  };
  assert.match((await run("explain", CLOUD))[1], /yes: Rented server/);
  assert.match((await run("explain", GOOGLE))[1], /never: a search/);
  assert.equal((await run("explain", "junk"))[0], 1);
  delete process.env.SCRAPER_CHECK_SITE_KEY; // the check is off, but the lists still say the same
  assert.match((await run("explain", CLOUD))[1], /On the lists as: cloud[^]*Asked: no/);
  process.env.SCRAPER_CHECK_SITE_KEY = "a";
  assert.match((await run("kept-about", HOME, "--delete"))[1], /Nothing is kept/);
  assert.equal((await run("report"))[0], 0);
  assert.equal((await run("--config", "nothing.json", "report"))[0], 2);
  assert.equal((await run("nonsense"))[0], 2);
});
