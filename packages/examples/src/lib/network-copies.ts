import { LISTINGS_PATH, MAX_DOCUMENT_BYTES, readDocument, type Copy, type ReadDocument } from "./network-listing";
import { askable, type Fetched, type PublicFetch } from "./public-fetch";
import { frontPageLinks, linksTo } from "./website-links";

// The listings of other servers, as this one last read them. Reading and searching never meet: a
// search looks at what is here, so a server that is slow, down or huge costs a searcher nothing. A
// server that stops answering keeps its last copies until they run out, an hour at most.

const DOCUMENT_MS = 15_000;
const AT_ONCE = 4;
const HOUR_MS = 3_600_000;
/** How long a website that does not answer keeps the word it gave. One that answers without the link loses it at once. */
const WEBSITE_GRACE_MS = 72 * HOUR_MS;
/** One server cannot send this one to look at thousands of websites at once. The rest wait for the next rounds, the longest waiting first. */
export const WEBSITES_PER_ROUND = 20;

type Trouble = Extract<Fetched, { ok: false }>["why"] | "unreadable";

export interface ServerState {
  readonly address: string;
  readonly name: string | null;
  readonly assistants: boolean;
  /** Shown in search. */
  readonly shown: readonly Copy[];
  /** Listings that are not shown, by website, and why. For the operator. */
  readonly withheld: readonly { readonly website: string; readonly listings: number; readonly why: "no link" | "not checked yet" }[];
  readonly refused: number;
  readonly readAt: number | null;
  /** Why the last read failed. */
  readonly trouble: Trouble | null;
}

interface WebsiteWord {
  readonly links: readonly URL[];
  /** When it last answered. */
  readonly goodAt: number;
  readonly askAgainAt: number;
}

export interface NetworkCopies {
  /** Read every server once. Never throws. */
  refresh(): Promise<void>;
  states(): readonly ServerState[];
}

/** The addresses in NETWORK_SERVERS. One that cannot be read stops the start: a typing mistake must not go unnoticed. */
export function serversFrom(raw: string | undefined, own: string | null): string[] {
  const addresses = (raw ?? "").split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const url = askable(part);
    if (!url || url.pathname !== "/" || url.search) throw new Error(`NETWORK_SERVERS has to be a list of addresses like https://book.example.org, and this is not one: ${part}`);
    return url.origin;
  });
  return [...new Set(addresses)].filter((address) => address !== own);
}

const nothing = (address: string): ServerState => ({ address, name: null, assistants: false, shown: [], withheld: [], refused: 0, readAt: null, trouble: null });

export function createNetworkCopies(deps: { servers: readonly string[]; fetchPublic: PublicFetch; now?: () => number }): NetworkCopies {
  const now = deps.now ?? Date.now;
  const states = new Map(deps.servers.map((address) => [address, nothing(address)]));
  const websites = new Map<string, WebsiteWord>();

  async function ask(website: string): Promise<void> {
    const known = websites.get(website);
    const links = await frontPageLinks(website, deps.fetchPublic);
    const silent = known && known.goodAt + WEBSITE_GRACE_MS > now() ? known : { links: [], goodAt: 0 };
    // Only links to servers that are read here are worth keeping.
    const word = links ? { links: links.filter((link) => states.has(link.origin)), goodAt: now() } : silent;
    websites.set(website, { links: word.links, goodAt: word.goodAt, askAgainAt: now() + HOUR_MS });
  }

  /** Split a server's copies into those a website stands behind and the rest. */
  async function backed({ address, operatorsOnly, copies }: ReadDocument): Promise<Pick<ServerState, "shown" | "withheld">> {
    const sites = [...Map.groupBy(copies, (c) => c.listing.website)];
    const askAgainAt = (website: string) => websites.get(website)?.askAgainAt ?? 0;
    const due = sites.map(([website]) => website).filter((w) => askAgainAt(w) <= now()).sort((a, b) => askAgainAt(a) - askAgainAt(b));
    await Promise.all(due.slice(0, WEBSITES_PER_ROUND).map(ask));

    const ownerOf = new Map(copies.map((c) => [c.listing.id, c.listing.owner]));
    const checked = sites.map(([website, on]) => {
      const word = websites.get(website);
      const { front, ids } = linksTo(word?.links ?? [], address);
      // A link to one court speaks for the same owner's other courts, and never for another owner's. One
      // to the front page speaks for whoever set up calendars there, and that can be anybody.
      const owners = new Set([...ids].map((id) => ownerOf.get(id)));
      const stands = (c: Copy) => owners.has(c.listing.owner) || (front && operatorsOnly);
      const left = on.filter((c) => !stands(c)).length;
      return { shown: on.filter(stands), withheld: left > 0 ? [{ website, listings: left, why: word ? ("no link" as const) : ("not checked yet" as const) }] : [] };
    });
    return { shown: checked.flatMap((c) => c.shown), withheld: checked.flatMap((c) => c.withheld) };
  }

  async function read(address: string): Promise<ServerState> {
    const before = states.get(address) ?? nothing(address);
    const kept = (trouble: Trouble): ServerState => ({ ...before, trouble, shown: before.shown.filter((c) => c.listing.expires > now()) });
    const got = await deps.fetchPublic(`${address}${LISTINGS_PATH}`, { maxBytes: MAX_DOCUMENT_BYTES, ms: DOCUMENT_MS });
    if (!got.ok) return kept(got.why);
    const document = await readDocument(new TextDecoder().decode(got.body), address, now());
    if (!document) return kept("unreadable");
    return { address, name: document.name, assistants: document.assistants, refused: document.refused, readAt: now(), trouble: null, ...(await backed(document)) };
  }

  return {
    async refresh() {
      for (const [website, { askAgainAt }] of websites) if (askAgainAt + WEBSITE_GRACE_MS < now()) websites.delete(website);
      const waiting = [...states.keys()];
      const worker = async (): Promise<void> => {
        for (let address = waiting.shift(); address !== undefined; address = waiting.shift()) {
          const state = await read(address).catch((err: unknown) => {
            console.error(`reading ${address} failed:`, err);
            return null;
          });
          if (state) states.set(address, state);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    },
    states: () => [...states.values()],
  };
}
