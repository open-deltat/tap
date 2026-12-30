import { authConfig } from "./auth-config";
import { dtPublic } from "./deltat";
import { createNetworkCopies, serversFrom, type NetworkCopies } from "./network-copies";
import { listingsDocument, openSigningKey } from "./network-publish";
import { ownSite, signsInByItself } from "./own-site";
import { publicBaseUrl } from "./public-base-url";
import { publicFetch } from "./public-fetch-live";
import { publicRegistry } from "./public-registry";

// This server's part in the network: what it publishes (served by app/.well-known/tap.json), and the
// servers whose listings its search shows (NETWORK_SERVERS, read by server.ts every few minutes).

const shared = globalThis as typeof globalThis & { __deltatNetwork?: NetworkCopies };

export const networkCopies = (): NetworkCopies =>
  (shared.__deltatNetwork ??= createNetworkCopies({ servers: serversFrom(process.env.NETWORK_SERVERS, publicBaseUrl), fetchPublic: publicFetch }));

const FRESH_MS = 60_000;
const made: { document: Promise<string> | null; at: number } = { document: null, at: 0 };

/** The document as text, made at most once a minute however many ask. Null where the site has no address of its own. */
export function publishedListings(): Promise<string> | null {
  const address = publicBaseUrl;
  if (!address) return null;
  if (!made.document || Date.now() - made.at > FRESH_MS) {
    made.at = Date.now();
    made.document = openSigningKey(process.env.LISTING_KEY_PATH?.trim() || "./data/listing-key.json")
      .then((key) => listingsDocument({ dt: dtPublic, registry: publicRegistry, key, address, name: ownSite()?.name ?? "Δt", assistants: authConfig() !== null, operatorsOnly: signsInByItself(), now: Date.now }))
      .then((document) => JSON.stringify(document));
    // A failed one is not kept for a minute.
    made.document.catch(() => (made.document = null));
  }
  return made.document;
}
