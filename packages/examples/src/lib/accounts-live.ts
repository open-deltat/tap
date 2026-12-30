import { openAccounts, readWelcome, type Accounts } from "./accounts";
import { signsInByItself } from "./own-site";

// One store per process, shared by server.ts and the Next app it hosts, like the registry
// (public-registry.ts says why).
const shared = globalThis as typeof globalThis & { __deltatAccounts?: Accounts };

export const accountsPath = (): string => process.env.ACCOUNTS_PATH?.trim() || "./data/accounts.json";
export const accounts = (): Accounts => (shared.__deltatAccounts ??= openAccounts(accountsPath()));

export const openWelcome = (token: string) =>
  readWelcome(token, { accounts: accounts(), secret: process.env.SESSION_SECRET?.trim() ?? "", now: Date.now() });

/**
 * On a site that signs people in by itself, only its owners set up calendars: anybody may make an
 * account to book, and a stranger's calendar would be published under the operator's address.
 */
export function maySetUpCalendars(principalId: string): boolean {
  if (!signsInByItself()) return true;
  const at = principalId.indexOf("#");
  return at >= 0 && accounts().get(principalId.slice(at + 1))?.owner === true;
}
