# scraper-check

An **"Are you human?" page for the visitors who look like scrapers and AI crawlers**, and only for them. For any Node.js site.

Most people never see it. A visitor who does ticks a box once and isn't asked again for 12 hours. **No address is ever blocked**:
everybody gets the check instead, so a real person behind a VPN can go on.

**Take the one for your framework**, if there is one. It brings this along:
[Next.js](https://github.com/JDODER260/next-scraper-check), [Express and NestJS](https://github.com/JDODER260/express-scraper-check),
[Fastify](https://github.com/JDODER260/fastify-scraper-check), [Koa](https://github.com/JDODER260/koa-scraper-check), [Hono](https://github.com/JDODER260/hono-scraper-check),
[SvelteKit](https://github.com/JDODER260/sveltekit-scraper-check), [Astro](https://github.com/JDODER260/astro-scraper-check), [Nuxt](https://github.com/JDODER260/nuxt-scraper-check),
[React Router and Remix](https://github.com/JDODER260/react-router-scraper-check).

Other languages: Python ([Django](https://github.com/JDODER260/django-scraper-check), [Flask](https://github.com/JDODER260/flask-scraper-check),
[FastAPI](https://github.com/JDODER260/fastapi-scraper-check), [the rest](https://github.com/JDODER260/scraper-check-python)) and
[C# / .NET](https://github.com/JDODER260/scraper-check-dotnet).

## Set it up

```
npm install scraper-check
```

1. Make two free keys for your site at [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/) (or hCaptcha, or reCAPTCHA v2).
   Your site doesn't have to be behind Cloudflare.
2. Make one check when the site starts, and put it before your pages:

```js
import { createServer } from "node:http";
import { nodeMiddleware, ScraperCheck } from "scraper-check";

const check = new ScraperCheck({
  siteKey: "...",
  secretKey: "...",                          // better: SCRAPER_CHECK_SITE_KEY and SCRAPER_CHECK_SECRET_KEY in the environment
  listsFile: "/var/lib/mysite/addresses.bin",
  addressHeader: "X-Real-IP",                // what your own proxy writes the visitor's address in. Leave it out without a proxy
  exemptPaths: ["/api/", "/webhooks/"],      // what programs are meant to use
  staticPaths: ["/static/"],                 // your pictures, scripts and styles
});
const guard = nodeMiddleware(check);

createServer((req, res) => guard(req, res, () => {
  res.end("The page you came for.");
})).listen(3000);
```

3. Download the address lists, now and every week (cron), or set `autoUpdate: true` and the site does it by itself:

```
npx scraper-check --lists-file /var/lib/mysite/addresses.bin update-lists
```

Until there are keys and lists, nobody is asked anything.

**An API isn't a page.** Programs are supposed to use it, so put it in `exemptPaths`, or they get the check.

**Express and Connect** take the same function: `app.use(nodeMiddleware(check))`, before your routes.

**A server that speaks in `Request` and `Response`:** tell it the address of the connection, which a `Request` doesn't hold.

```js
import { checkRequest } from "scraper-check";

const answer = await checkRequest(check, request, { remote: addressOfTheConnection });
if (answer) return answer;                   // else go on
```

## Who is asked

Programs that say they are scrapers, addresses of known scrapers, rented servers, VPNs and Tor, browsers that don't send what a real one always
sends, whoever asks for hidden files like `/.env`, and anybody who opens more than 60 different pages in a minute.

**Never asked:** people who are signed in (tell it how, with `signedIn`), whoever passed, the real crawlers of Google, Bing, Apple and DuckDuckGo,
uptime monitors, your own server, and anything but opening a page. When something breaks (the store, the lists, the provider), the visitor gets through.

## Settings

| Setting | Left out | |
| --- | --- | --- |
| `enabled` | `true` | |
| `provider` | `"turnstile"` | or `"hcaptcha"`, `"recaptcha"` |
| `siteKey`, `secretKey` | | from the provider |
| `listsFile` | | where the address lists are kept |
| `autoUpdate`, `updateDays` | `false`, `7` | the running site downloads new lists by itself |
| `updateNames` | `false` | also download the newest names of scrapers |
| `listsOn`, `listsOff`, `extraLists` | | [which lists](https://jdoder260.github.io/django-scraper-check/lists/), by name |
| `addressHeader` | `""` | `"X-Real-IP"` or `"X-Forwarded-For"`, if your own proxy sets it |
| `trustedProxies` | `[]` | proxies of yours with public addresses |
| `behindCloudflare` | `true` | `false` if Cloudflare isn't in front of your site |
| `onlyWatch` | `false` | count who would be asked, ask nobody. A good way to start |
| `askAbroad`, `homeCountries` | `false`, `["US"]` | also ask everybody from elsewhere |
| `allowIps`, `askIps` | `[]` | never asked, always asked |
| `allowNames`, `askNames` | `[]` | the same by a piece of the browser's name |
| `exemptPaths`, `staticPaths` | `[]` | beginnings of addresses that are never asked: an API, files |
| `notHidden` | `[]` | beginnings of addresses not to take for hidden files, like `/wp-login.php` |
| `visitorCookie` | `""` | a cookie every visitor of yours gets: who never keeps it is a program |
| `askStraightTo` | `[]` | pages where a visitor from nowhere, with no cookie, is asked at once |
| `pagesAMinute`, `pagesAnHour` | `60`, `600` | different pages before being asked |
| `passHours`, `keepDays` | `12`, `30` | how long a pass lasts, and how long an address stays watched |
| `contact` | `""` | an email address, phone number or page, for who can't do the check. **Set it** |
| `humanPath` | `"/are-you-human/"` | the check's own address |
| `store` | memory | `new RedisStore(client)` |
| `signedIn` | | a function: the request in, `true` for people who are never asked |
| `onAsked`, `onPassed` | | functions called with the request and the reason |
| `template` | | a function that draws your own page from a `Page` (use `escapeHtml` on what you put in it) |
| `log` | the console | where it says what you should know: `{ warn, error }` |

A mistake in the settings is an error when the site starts, with words that say what is wrong.

**More than one process** (cluster, PM2)? Each counts for itself, so with three the page limits are about three times as high. To share, give it
your own connected client of the package `redis` or `ioredis`: `store: new RedisStore(client)`.

**Behind nginx**, set the header yourself, so a visitor can't: `proxy_set_header X-Real-IP $remote_addr;`

**A Content-Security-Policy** must let the check's box in, on the check page only. `nodeMiddleware` does that for a header that is set before it.
Elsewhere `check.csp(policy)` gives you the changed header.

**`autoUpdate` on a busy site:** reading the lists takes about ten seconds of work, in small pieces, but once a week it can hold the server up
for about half a second. The command from cron doesn't.

## Is it working?

```
npx scraper-check --config scraper-check.json explain 203.0.113.9     would this address be asked, and why?
npx scraper-check --config scraper-check.mjs report                   who was asked, day by day (needs Redis)
npx scraper-check --config scraper-check.mjs kept-about 203.0.113.9   what is kept about somebody, --delete takes it away
```

The file holds your settings: as JSON, or as the default export of a `.js` or `.mjs` file, which can also have a `store`.

**In your own tests:** `scraper-check/testing` has a tiny set of lists (`testSettings()`), a provider that needs no internet (`testParts`), what a real
browser sends (`BROWSER`) and made-up visitors (`HOME`, `CLOUD`, `VPN`...).

## Good to know

* Your server sends nothing about your visitors to anybody. Only who is asked meets the provider, who then sees their address and browser.
* It keeps no log of visits. It counts pages for an hour, and keeps the addresses it caught for `keepDays`. Say so in your
  [privacy policy](https://jdoder260.github.io/django-scraper-check/legal/).
* The package contains no address lists. Your server downloads them from the people who make them, [on their terms](https://jdoder260.github.io/django-scraper-check/lists/).
* It has no other packages in it. Node.js 20 or newer, with `import` or `require`, and types for TypeScript.
* **Not in this version**, but in the one for Django: learning from your own visits, and admin pages.
* It needs Node.js: a file to read and memory that stays. It doesn't run in a browser, nor on "edge" servers.
* A scraper that runs a real browser on a home connection and reads slowly gets in. This makes copying a whole site slow and dear, not impossible.

## For a framework of your own

`check.check(visit)` gives an `Answer` to send, or `null` for "go on". [node.ts](https://github.com/JDODER260/scraper-check-js/blob/main/src/node.ts)
and [web.ts](https://github.com/JDODER260/scraper-check-js/blob/main/src/web.ts) show how.

It gives the same answers as django-scraper-check: `tests/conformance.json` holds that library's own, and every test run compares with them.

## Use at your own risk

This comes as it is, with no warranty. You are responsible for your own site and for keeping to the laws that apply to it. As far as the law allows, the
authors aren't liable for anything that comes from using it. [The whole notice](https://github.com/JDODER260/scraper-check-js/blob/main/DISCLAIMER.md).

[MIT](https://github.com/JDODER260/scraper-check-js/blob/main/LICENSE). This project has nothing to do with Cloudflare, hCaptcha, Google or any other company named here.
