// Over real sockets, and as somebody who installed the package would use it.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import * as esm from "scraper-check";
import * as testing from "scraper-check/testing";

import { CLOUD, folder, header, HOME, HUMAN, make } from "./helpers.mjs";

const { BROWSER } = testing;
const CSP = "default-src 'self'";

/** fetch can't leave out what a browser always sends, and follows redirects. */
function ask(port, path, { address = HOME, method = "GET", headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const sent = request({ port, path, method, agent: false, headers: { ...BROWSER, "X-Real-IP": address, ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (piece) => (text += piece)).on("end", () => done({ status: res.statusCode, headers: res.headers, text }));
    });
    sent.on("error", fail).end(body);
  });
}

async function serving(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready));
  t.after(() => server.close());
  return server.address().port;
}

test("node:http", async (t) => {
  const guard = esm.nodeMiddleware(make());
  const port = await serving(t, (req, res) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("Set-Cookie", "seen=1");
    void guard(req, res, async () => {
      let body = "";
      for await (const piece of req) body += piece;
      res.end(`the page ${body}`);
    });
  });
  const page = await ask(port, "/a");
  assert.deepEqual([page.status, page.text, page.headers["content-security-policy"]], [200, "the page ", CSP]);
  assert.equal((await ask(port, "/a", { address: CLOUD, method: "POST", body: "their own form" })).text, "the page their own form");
  const asked = await ask(port, "/a?b=1", { address: CLOUD });
  assert.equal(asked.status, 403);
  assert.match(asked.headers["content-security-policy"], /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  const form = { "Content-Type": "application/x-www-form-urlencoded" };
  const passed = await ask(port, HUMAN, { address: CLOUD, method: "POST", headers: form, body: testing.goodForm("/a?b=1", "cloud") });
  assert.deepEqual([passed.status, passed.headers.location, passed.headers["set-cookie"].length], [303, "/a?b=1", 2]);
  const cookie = passed.headers["set-cookie"][1].split(";")[0];
  assert.equal((await ask(port, "/a?b=1", { address: CLOUD, headers: { cookie } })).status, 200);
  const huge = await ask(port, HUMAN, { address: CLOUD, method: "POST", headers: form, body: "a=1&".repeat(500_000) });
  assert.equal(huge.status, 403);
  assert.equal((await ask(port, HUMAN, { address: CLOUD, method: "HEAD" })).text, "");
  assert.equal((await ask(port, "/caf%C3%A9/%zz", { address: HOME })).status, 200);
});

test("Request and Response", async () => {
  const check = make();
  const about = { remote: "127.0.0.1" };
  const headers = { ...BROWSER, "x-real-ip": CLOUD };
  assert.equal(await esm.checkRequest(check, new Request("https://shop.example/a", { headers: { ...headers, "x-real-ip": HOME } }), about), null);
  const asked = await esm.checkRequest(check, new Request("https://shop.example/a?b=1", { headers }), about);
  assert.equal(asked.status, 403);
  assert.match(await asked.text(), /value="\/a\?b=1"/);
  const post = { method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: testing.goodForm("/a") };
  const passed = await esm.checkRequest(check, new Request(`https://shop.example${HUMAN}`, post), about);
  assert.equal(passed.status, 303);
  assert.match(passed.headers.get("set-cookie"), /; Secure/);
  assert.equal((await esm.checkRequest(check, new Request(`https://shop.example${HUMAN}`, { method: "POST", headers }), about)).status, 403);
});

test("with require, and the helpers for tests of your own", async () => {
  const cjs = createRequire(import.meta.url)("scraper-check");
  assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort());
  const file = join(folder(), "settings.mjs");
  writeFileSync(file, "export default { pagesAMinute: 5 };");
  for (const { readSettings } of [cjs, esm]) assert.deepEqual(await readSettings(file), { pagesAMinute: 5 });
  for (const { ScraperCheck } of [cjs, esm]) {
    const check = new ScraperCheck(await testing.testSettings(), testing.testParts);
    const comes = (address) => check.check({ method: "GET", target: "/", https: true, remote: "127.0.0.1", headers: { ...BROWSER, "x-real-ip": address }, native: null });
    assert.equal(header(await comes(testing.CLOUD), "Content-Type"), "text/html; charset=utf-8");
    for (const address of [testing.SCRAPER, testing.VPN]) assert.ok(await comes(address));
    for (const address of [testing.HOME, testing.ABROAD, testing.GOOGLE]) assert.equal(await comes(address), null);
  }
});
