// What a short name can be: the `club` of https://club.delt.at. Pure and without server imports, so that
// a form can say the same before anything is sent.

const MIN_LENGTH = 3;
const MAX_LENGTH = 30;

/**
 * Names that mean something else to a person, a browser or a mail server, and every first part of an
 * address on this site (a test compares them with the folders of the app).
 */
const RESERVED: ReadonlySet<string> = new Set([
  // Us, and other things we make.
  ...["delt", "deltat", "kardashev", "kardashevcatalyst", "mitts", "tap"],
  // Where people expect the site itself, or somebody who speaks for it.
  ...["about", "abuse", "account", "accounts", "admin", "administrator", "app", "apps", "assistant", "billing", "blog", "compliance", "contact", "feedback"],
  ...["help", "helpdesk", "home", "info", "legal", "moderator", "news", "newsletter", "official", "owner", "press", "pricing", "privacy", "root", "secure"],
  ...["security", "service", "services", "shop", "staff", "status", "store", "support", "system", "team", "terms", "trust"],
  // Where people sign in, pay, or type something nobody else should get.
  ...["2fa", "activate", "cart", "checkout", "confirm", "cookie", "cookies", "forgotpassword", "identity", "invoice", "invoices", "login", "logout", "member"],
  ...["members", "mfa", "oauth", "oidc", "order", "orders", "otp", "password", "passwords", "passwort", "pay", "payment", "payments", "profile", "recover"],
  ...["refund", "refunds", "register", "reset", "resetpassword", "saml", "session", "settings", "signin", "signout", "signup", "sso", "subscribe", "token"],
  ...["unsubscribe", "update", "user", "users", "verification", "verify"],
  // Machines and protocols.
  ...["alerts", "assets", "autoconfig", "autodiscover", "backup", "beta", "cdn", "database", "dev", "dns", "donotreply", "email", "emails", "ftp", "git"],
  ...["host", "hostmaster", "imap", "internal", "intranet", "localhost", "mail", "mailer", "mailerdaemon", "monitoring", "mta-sts", "mx", "name", "names"],
  ...["noreply", "notifications", "notify", "ns1", "ns2", "ns3", "pop", "pop3", "postmaster", "preview", "proxy", "sandbox", "server", "smtp", "ssh", "ssl"],
  ...["staging", "static", "test", "vpn", "webhook", "webhooks", "webmail", "webmaster", "wpad", "www", "www1", "www2"],
  // This site's own addresses.
  ...["actions", "api", "apple-icon", "auth", "bookings", "calendar", "callback", "claim", "compare", "dashboard", "demo", "demos", "docs", "embed", "embed-test"],
  ...["icon", "impressum", "llms", "mcp", "new", "opengraph-image", "robots", "search", "sign-in", "sitemap", "templates", "tools", "welcome"],
]);

/** What a quick look takes a name for. A 1 is read as l and as i. */
const looksLike = (name: string): string[] => {
  const read = name.replaceAll("rn", "m").replaceAll("vv", "w").replaceAll("0", "o").replaceAll("3", "e").replaceAll("5", "s");
  return [name, read.replaceAll("1", "l"), read.replaceAll("1", "i")];
};
/** Our own name in one of its spellings, as whole words: "delta-tennis" is somebody else. */
const saysDeltat = (name: string) => ["-deltat-", "-delt-at-", "-delta-t-"].some((us) => `-${name}-`.includes(us));
const isReserved = (name: string) => looksLike(name).some((read) => RESERVED.has(read) || RESERVED.has(read.replaceAll("-", "")) || saysDeltat(read));

const isLetterOrDigit = (c: string) => (c >= "a" && c <= "z") || (c >= "0" && c <= "9");

/** Why this cannot be anybody's name, or null. Whether somebody has it already is another question (name-registry.ts). */
export function nameProblem(name: string): string | null {
  if (name.length < MIN_LENGTH || name.length > MAX_LENGTH) return `A name has ${MIN_LENGTH} to ${MAX_LENGTH} characters.`;
  if (![...name].every((c) => isLetterOrDigit(c) || c === "-")) return "A name has only the letters a to z, digits and hyphens.";
  if (name.startsWith("-") || name.endsWith("-")) return "A name starts and ends with a letter or a digit.";
  // Two together are how other alphabets are written in addresses (xn--), where one name can look like another.
  if (name.includes("--")) return "A name has no two hyphens together.";
  if (isReserved(name)) return "This name is reserved. Choose another.";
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
