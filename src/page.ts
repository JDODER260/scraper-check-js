/** The "Are you human?" page itself: its words, its links and its HTML. */
import { words as WORDS } from "./data.js";
import type { Provider } from "./provider.js";

export type Words = (typeof WORDS)["en"];
export type Language = keyof typeof WORDS;

export const NO_STORE: [string, string][] = [
  ["X-Robots-Tag", "noindex, nofollow"],
  ["Cache-Control", "max-age=0, no-cache, no-store, must-revalidate, private"],
  ["Vary", "Accept-Language, Cookie"],
];

/** Where to go on to: a path on this site, or "/". Never another site. */
export function nextPath(text: string): string {
  return /^\/(?![/\\])[^\\\x00-\x1f\x7f]*$/.test(text) ? text : "/";
}

const OURS = new Map<string, Language>([...(Object.keys(WORDS) as Language[]).map((tag) => [tag.toLowerCase(), tag] as const), ["pt", "pt-BR"]]);

/** The best of our languages for an Accept-Language header. */
export function language(accept: string): Language {
  let best: Language = "en";
  let most = 0;
  for (const piece of accept.slice(0, 1000).split(",")) {
    const [tag = "", ...rest] = piece.trim().toLowerCase().split(";");
    const q = rest.length ? /^\s*q\s*=\s*([01](?:\.\d{0,3})?)\s*$/.exec(rest.join(";")) : ["", "1"];
    const found = OURS.get(tag) ?? OURS.get(tag.split("-")[0] as string);
    if (q && found && Number(q[1]) > most) {
      most = Number(q[1]);
      best = found;
    }
  }
  return best;
}

export interface Contact {
  href: string;
  /** Empty for a page: the page has words for that. */
  text: string;
}

export function contactLink(contact: string): Contact | null {
  const said = contact.trim();
  if (/^(?:\/(?!\/)\S*|https?:\/\/\S+)$/.test(said)) return { href: said, text: "" };
  const plain = said.replace(/^(mailto|tel):/, "");
  if (/^[^@\s/:?]+@[^@\s/:?]+$/.test(plain)) return { href: `mailto:${plain}`, text: plain };
  if (/^\+?[\d\s().-]{5,}$/.test(plain)) return { href: `tel:${plain.replace(/[^\d+]/g, "")}`, text: plain };
  return null;
}

/** Everything the page needs. Nothing in it is escaped yet: a template of your own must do that. */
export interface Page {
  /** Where the form posts to. */
  action: string;
  /** The address of the style sheet. */
  style: string;
  next: string;
  why: string;
  /** They tried, and it didn't work. */
  failed: boolean;
  siteKey: string;
  provider: Provider;
  contact: Contact | null;
  lang: string;
  words: Words;
  nonce: string;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (one) => ESCAPES[one] as string);

export function drawPage(page: Page): string {
  const e = escapeHtml;
  const w = page.words;
  const contact = page.contact
    ? `\n  <p>${e(w.cant)} <a href="${e(page.contact.href)}">${e(page.contact.text || w.contact)}</a></p>`
    : "";
  return `<!doctype html>
<html lang="${e(page.lang)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(w.title)}</title>
  <link rel="stylesheet" href="${e(page.style)}">
  <script src="${e(page.provider.script)}"${page.nonce ? ` nonce="${e(page.nonce)}"` : ""} async defer></script>
</head>
<body>
<main>
  <h1>${e(w.title)}</h1>
  <p>${e(w.intro)}</p>${page.failed ? `\n  <p class="error" role="alert">${e(w.failed)}</p>` : ""}
  <form method="post" action="${e(page.action)}">
    <input type="hidden" name="next" value="${e(page.next)}">
    <input type="hidden" name="why" value="${e(page.why)}">
    <div class="${e(page.provider.css_class)}" data-sitekey="${e(page.siteKey)}"></div>
    <button type="submit">${e(w.continue)}</button>
  </form>
  <noscript><p>${e(w.noscript)}</p></noscript>
  <p class="small">${e(w.cookies)}</p>${contact}
</main>
</body>
</html>
`;
}
