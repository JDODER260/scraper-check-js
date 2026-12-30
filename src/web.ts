/** For servers that speak in web-standard Request and Response: Deno, Bun, Hono, SvelteKit, Astro, Next.js. */
import type { ScraperCheck } from "./core.js";
import type { Answer, Visit } from "./request.js";

export interface WebVisit<Native = globalThis.Request> {
  /** The address of the connection, as the server tells it. "" only for a socket file. */
  remote: string;
  prefix?: string;
  route?: string;
  nonce?: string;
  /** What your functions are given, if not the Request. */
  native?: Native;
}

export function webVisitOf(request: globalThis.Request, about: WebVisit<any>): Visit {
  const url = new URL(request.url);
  return {
    method: request.method, target: url.pathname + url.search, https: url.protocol === "https:", headers: request.headers, native: request,
    body: async (most) => {
      const pieces: Uint8Array[] = [];
      let size = 0;
      for await (const piece of (request.body ?? []) as AsyncIterable<Uint8Array>) {
        pieces.push(piece);
        size += piece.length;
        if (size > most) break;
      }
      return Buffer.concat(pieces);
    },
    ...about,
  };
}

export function toResponse(answer: Answer): Response {
  return new Response(answer.body || null, { status: answer.status, headers: answer.headers });
}

/** The Response to send instead of the page, or null for "go on". */
export async function checkRequest(check: ScraperCheck, request: globalThis.Request, about: WebVisit<any>): Promise<Response | null> {
  const answer = await check.check(webVisitOf(request, about));
  return answer && toResponse(answer);
}
