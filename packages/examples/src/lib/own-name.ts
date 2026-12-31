import type { LinkState, NameLink } from "./name-link";
import { publicBaseUrl } from "./public-base-url";

// How it stands with the name this site has at delt.at. Apart from names-live.ts, which holds the
// connection, because that needs every store of the site and these are read by some of them.

const shared = globalThis as typeof globalThis & { __deltatNameLink?: NameLink };

/** Null when this site has no name. */
export const ownName = (): LinkState | null => shared.__deltatNameLink?.state() ?? null;

const onlyHere = (address: string | null): boolean => address === null || ["localhost", "127.0.0.1", "[::1]"].includes(new URL(address).hostname);

/** Where a link to a booking page has to lead so that others can open it. A site that answers only on its own computer is reached by its name. */
export function guestsComeTo(): string | null {
  const name = ownName();
  return name?.kind === "open" && onlyHere(publicBaseUrl) ? name.address : publicBaseUrl;
}
