// What a short name can be: the `club` of https://club.delt.at. Pure and without server imports, so that
// a form can say the same before anything is sent.

const MIN_LENGTH = 3;
const MAX_LENGTH = 30;

/**
 * Names that mean something else to a person, a browser or a mail server, and every first part of an
 * address on this site (a test compares them with the folders of the app).
 */
const RESERVED: ReadonlySet<string> = new Set([
  // Where people expect the site itself, or somebody who speaks for it.
  ...["about", "abuse", "account", "accounts", "admin", "administrator", "app", "apps", "assistant", "billing", "blog", "contact", "deltat", "help", "home"],
  ...["info", "invoice", "legal", "login", "logout", "news", "official", "pay", "payment", "payments", "press", "pricing", "privacy", "register", "root"],
  ...["secure", "security", "service", "shop", "signin", "signup", "status", "store", "support", "system", "tap", "team", "terms", "verify"],
  // Machines and protocols.
  ...["assets", "autoconfig", "autodiscover", "beta", "cdn", "dev", "dns", "ftp", "git", "hostmaster", "imap", "localhost", "mail", "mta-sts", "mx"],
  ...["name", "names", "ns1", "ns2", "ns3", "pop", "pop3", "postmaster", "preview", "proxy", "sandbox", "smtp", "ssh", "ssl", "staging", "static"],
  ...["test", "vpn", "webmail", "webmaster", "wpad", "www", "www1", "www2"],
  // This site's own addresses.
  ...["actions", "api", "apple-icon", "auth", "bookings", "calendar", "callback", "compare", "dashboard", "demo", "demos", "docs", "embed", "embed-test"],
  ...["icon", "impressum", "llms", "mcp", "new", "opengraph-image", "robots", "search", "sign-in", "sitemap", "templates", "tools", "welcome"],
]);

const isLetterOrDigit = (c: string) => (c >= "a" && c <= "z") || (c >= "0" && c <= "9");

/** Why this cannot be anybody's name, or null. Whether somebody has it already is another question (name-registry.ts). */
export function nameProblem(name: string): string | null {
  if (name.length < MIN_LENGTH || name.length > MAX_LENGTH) return `A name has ${MIN_LENGTH} to ${MAX_LENGTH} characters.`;
  if (![...name].every((c) => isLetterOrDigit(c) || c === "-")) return "A name has only the letters a to z, digits and hyphens.";
  if (name.startsWith("-") || name.endsWith("-")) return "A name starts and ends with a letter or a digit.";
  // Two together are how other alphabets are written in addresses (xn--), where one name can look like another.
  if (name.includes("--")) return "A name has no two hyphens together.";
  if (RESERVED.has(name)) return "This name is reserved. Choose another.";
  return null;
}

/** The name in `club.delt.at`, asked for on a site at `delt.at`. Null for the site itself and for anything that is no name. */
export function nameOfHost(host: string | null, siteHost: string): string | null {
  const [asked = ""] = (host ?? "").toLowerCase().split(":");
  if (!asked.endsWith(`.${siteHost}`)) return null;
  const name = asked.slice(0, -siteHost.length - 1);
  return nameProblem(name) === null ? name : null;
}

/** Said wherever somebody chooses one. */
export const NAME_IS_LENT = "The name is lent to you, not yours. We can take it back, and at once if it is used to harm people. If you need an address that is yours, use a domain of your own.";
