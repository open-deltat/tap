import { makeWelcome, readAccounts } from "@open-deltat/examples/lib/accounts";
import { accountsPath } from "@open-deltat/examples/lib/accounts-live";
import { publicBaseUrl } from "@open-deltat/examples/lib/public-base-url";

// Prints a link with which one person sets their password, once, within a day. For the first owner,
// for more owners, and for somebody who forgot theirs. Whoever has the link is that person, so send
// it only to them.
//
//   bun run scripts/welcome-link.ts ada@example.org --owner

const [email, ...flags] = process.argv.slice(2);
const secret = process.env.SESSION_SECRET?.trim();

function link(): string {
  if (!email || flags.some((flag) => flag !== "--owner")) throw "Use it like this: welcome-link.ts ada@example.org [--owner]";
  if (!secret || !publicBaseUrl) throw "SESSION_SECRET and PUBLIC_BASE_URL have to be set, the same as for the site.";
  const token = makeWelcome({ email, owner: flags.includes("--owner"), accounts: readAccounts(accountsPath()), secret, now: Date.now() });
  if (!token) throw "That email does not look right.";
  return `${publicBaseUrl}/welcome/${token}`;
}

try {
  console.log(link());
} catch (err) {
  console.error(String(err));
  process.exit(1);
}
