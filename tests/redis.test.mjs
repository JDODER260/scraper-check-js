// On a real Redis, with both of its clients: REDIS_URL=redis://localhost/0
import assert from "node:assert/strict";
import { test } from "node:test";

import { RedisStore } from "../dist/esm/index.js";
import { parseAddress } from "../dist/esm/ip.js";
import { CLOUD, cookieOf, HOME, make, passing, visit } from "./helpers.mjs";

const url = process.env.REDIS_URL;

async function tried(client) {
  const store = new RedisStore(client);
  const key = `scraper_check:test:${process.pid}`;
  for (const one of ["a", "n"]) await store.delete(key + one);
  assert.deepEqual([await store.add(`${key}a`, "1", 60), await store.add(`${key}a`, "2", 60), await store.get(`${key}a`)], [true, false, "1"]);
  const counts = await Promise.all(Array.from({ length: 200 }, () => store.incr(`${key}n`, 60)));
  assert.equal(Math.max(...counts), 200);
  await store.set(`${key}a`, "3", 60);
  assert.equal(await store.get(`${key}a`), "3");
  for (const one of ["a", "n"]) await store.delete(key + one);
  assert.equal(await store.get(`${key}a`), null);
  const [one, two] = [make({ store }), make({ store })];
  for (const address of [HOME, CLOUD]) await one.watcher.forgetAbout(parseAddress(address));
  assert.ok(await one.check(visit(HOME, "/.env")));
  assert.ok(await two.check(visit(HOME, "/")), "the other one knows");
  const cookie = cookieOf(await passing(two, HOME));
  assert.equal(await one.check(visit(HOME, "/", { headers: { cookie } })), null);
  await one.watcher.forgetAbout(parseAddress(HOME));
  assert.deepEqual(await two.watcher.keptAbout(parseAddress(HOME)), {});
}

test("the package redis", { skip: !url }, async () => {
  const { createClient } = await import("redis");
  const client = await createClient({ url }).connect();
  try {
    await tried(client);
  } finally {
    client.destroy();
  }
});

test("the package ioredis", { skip: !url }, async () => {
  const { Redis } = await import("ioredis");
  const client = new Redis(url);
  try {
    await tried(client);
  } finally {
    client.disconnect();
  }
});
