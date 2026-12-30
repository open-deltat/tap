import { askable, type PublicFetch } from "./public-fetch";

// Does the club exist, and is this its calendar? A server can sign any name it likes, and an invented
// owner with a real club's name looks exactly like the club. Nobody here checks people. What is
// checked instead is something only the club can do: put a link on the front page of its own website
// to the place where it is booked. The search shows the website's address beside the name, so a
// person can see whose word it is.
//
// It proves that whoever runs that website sends people here. It does not prove that the website is
// the club's: somebody can register a name that looks like it. See /docs/network.

const MAX_PAGE_BYTES = 3_000_000;
const PAGE_MS = 10_000;
/** Far more than any front page has. Three megabytes hold 300,000. */
export const MAX_LINKS = 5_000;
/** A page, a comment or an advertisement that marks its link as not its own word does not count. */
const NOT_ITS_WORD = ["nofollow", "ugc", "sponsored"];

interface Rewriter {
  on(selector: string, handlers: { element(element: { getAttribute(name: string): string | null }): void }): Rewriter;
  transform(html: string): string;
}
/** Bun's HTML parser. This file runs in server.ts and in tests, both of them Bun. */
declare const HTMLRewriter: new () => Rewriter;

const bare = (host: string) => (host.startsWith("www.") ? host.slice(4) : host);

export function linksOn(html: string, page: URL): URL[] {
  const links: URL[] = [];
  new HTMLRewriter()
    .on("a[href]", {
      element(a) {
        if (links.length >= MAX_LINKS) return;
        const rel = (a.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        // The parser hands attributes over as they are written, and & is the one that addresses contain.
        const href = (a.getAttribute("href") ?? "").trim().replaceAll("&amp;", "&");
        if (rel.some((word) => NOT_ITS_WORD.includes(word)) || !URL.canParse(href, page.href)) return;
        links.push(new URL(href, page));
      },
    })
    .transform(html);
  return links;
}

/** The https links on a website's front page, or null when it could not be read. */
export async function frontPageLinks(website: string, fetchPublic: PublicFetch): Promise<URL[] | null> {
  const asked = askable(website);
  if (!asked) return null;
  const got = await fetchPublic(`https://${asked.hostname}/`, { maxBytes: MAX_PAGE_BYTES, ms: PAGE_MS });
  // Another host's page is another host's word: a parked name often forwards to a marketplace.
  if (!got.ok || bare(got.url.hostname) !== bare(asked.hostname)) return null;
  return linksOn(new TextDecoder().decode(got.body), got.url).filter((link) => link.protocol === "https:");
}

/** What a website's links say about one server: that it sends people there at all, and to which calendars. */
export function linksTo(links: readonly URL[], address: string): { readonly front: boolean; readonly ids: ReadonlySet<string> } {
  const there = links.filter((link) => link.origin === address);
  return {
    front: there.some((link) => link.pathname === "/"),
    ids: new Set(there.flatMap((link) => {
      const [, page, id] = link.pathname.split("/");
      return page === "b" && id ? [id] : [];
    })),
  };
}
