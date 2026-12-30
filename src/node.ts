/** For node:http, and for whatever is built on it: http.createServer((req, res) => check(req, res, () => ...)). */
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ScraperCheck } from "./core.js";
import type { Answer, Visit } from "./request.js";

/** What Express, Connect and the like add to a request. */
type NodeRequest = IncomingMessage & { originalUrl?: string; baseUrl?: string; body?: unknown };

/** The visit in a request of node:http. */
export function visitOf<R extends NodeRequest>(req: R): Visit<R> {
  return {
    method: req.method ?? "GET",
    target: req.originalUrl ?? req.url ?? "/",
    https: "encrypted" in req.socket,
    remote: req.socket.remoteAddress ?? "",
    headers: req.headers as Record<string, string | string[] | undefined>,
    prefix: req.baseUrl,
    body: (most) => formOf(req, most),
    native: req,
  };
}

async function formOf(req: NodeRequest, most: number): Promise<Buffer | string | Record<string, unknown>> {
  // Somebody (express.urlencoded, say) read it already.
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body as Record<string, unknown>;
  if (typeof req.body === "string" || Buffer.isBuffer(req.body)) return req.body;
  if (req.readableEnded) return "";
  const pieces: Buffer[] = [];
  let size = 0;
  await new Promise<void>((done) => {
    const more = (piece: Buffer) => {
      size += piece.length;
      if (size <= most) pieces.push(piece); // the rest is let go, so that the answer still gets through
      else pieces.push(piece.subarray(0, Math.max(0, most - (size - piece.length))));
    };
    req.on("data", more);
    for (const end of ["end", "error", "close"]) req.once(end, () => done());
  });
  return Buffer.concat(pieces);
}

export function sendAnswer(res: ServerResponse, answer: Answer): void {
  res.statusCode = answer.status;
  for (const [name, value] of answer.headers) res.setHeader(name, name === "Set-Cookie" ? [res.getHeader(name) ?? [], value].flat().map(String) : value);
  res.end(answer.body);
}

const POLICIES = ["content-security-policy", "content-security-policy-report-only"];

/** (req, res, next) => ... for node:http, Connect and Express. */
export function nodeMiddleware(check: ScraperCheck): (req: NodeRequest, res: ServerResponse, next: () => unknown) => Promise<void> {
  return async (req, res, next) => {
    // They left. With nobody there, their address can't be asked for any more.
    if (req.socket.destroyed) return void next();
    const answer = await check.check(visitOf(req));
    if (!answer || res.headersSent) return void next();
    if (answer.asking) {
      for (const name of POLICIES) {
        const policy = res.getHeader(name);
        if (policy !== undefined) res.setHeader(name, [policy].flat().map((one) => check.csp(String(one))));
      }
    }
    sendAnswer(res, answer);
  };
}
