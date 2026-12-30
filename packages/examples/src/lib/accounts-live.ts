import type { VerifiedPrincipal } from "@open-deltat/mcp";
import { holderOf, openAccounts, readWelcome, type Accounts } from "./accounts";
import { signsInByItself } from "./own-site";

// One store per process, shared by server.ts and the Next app it hosts, like the registry
// (public-registry.ts says why).
const shared = globalThis as typeof globalThis & { __deltatAccounts?: Accounts };

export const accountsPath = (): string => process.env.ACCOUNTS_PATH?.trim() || "./data/accounts.json";
export const accounts = (): Accounts => (shared.__deltatAccounts ??= openAccounts(accountsPath()));

export const openWelcome = (token: string) =>
  readWelcome(token, { accounts: accounts(), secret: process.env.SESSION_SECRET?.trim() ?? "", now: Date.now() });

/**
 * A token check that also refuses a token whose person has a new password since. Only a site that
 * signs people in by itself can know that.
 */
export function stillSignedIn(verify: (token: string) => Promise<VerifiedPrincipal | null>): (token: string) => Promise<VerifiedPrincipal | null> {
  if (!signsInByItself()) return verify;
  return async (token) => {
    const principal = await verify(token);
    return principal && holderOf(token, accounts()) ? principal : null;
  };
}

/** The account behind a principal (`iss#id`), on a site that signs people in by itself. */
function accountOf(principalId: string) {
  const at = principalId.indexOf("#");
  return at >= 0 ? accounts().get(principalId.slice(at + 1)) : undefined;
}

/** What somebody typed to make their account here, which nobody checked. Null where another provider signs people in. */
export const typedAddressOf = (principalId: string): string | null => (signsInByItself() ? (accountOf(principalId)?.email ?? null) : null);

/**
 * On a site that signs people in by itself, only its owners set up calendars: anybody may make an
 * account to book, and a stranger's calendar would be published under the operator's address.
 */
export const maySetUpCalendars = (principalId: string): boolean => !signsInByItself() || accountOf(principalId)?.owner === true;
