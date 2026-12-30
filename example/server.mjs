// A tiny site with the check in front of it. npm install && npm run build && node example/server.mjs, then open http://localhost:8000/
//
// The address lists are downloaded first, which takes about half a minute. The keys are Turnstile's own for testing: they
// always pass. You are on this computer, so you aren't asked. See the check itself at http://localhost:8000/are-you-human/
import { createServer } from "node:http";

import { nodeMiddleware, ScraperCheck } from "scraper-check";

const guard = nodeMiddleware(
  new ScraperCheck({
    siteKey: "1x00000000000000000000AA",
    secretKey: "1x0000000000000000000000000000000AA",
    listsFile: "addresses.bin",
    autoUpdate: true,
    contact: "help@example.com",
  }),
);

createServer((req, res) => guard(req, res, () => res.end("The page you came for."))).listen(8000, "127.0.0.1");
