import { CONTACT_EMAIL } from "./contact-email";
import { publicBaseUrl } from "./public-base-url";

// One switch between two sites built from the same code. SITE_NAME unset: delt.at, with its docs,
// demos and prices. SITE_NAME set: somebody's own site, which shows their places and nothing of ours.
//
// Read when called, not when the module loads: the image is built once and configured where it runs.

export interface OwnSite {
  readonly name: string;
  /** Where the operator's legal notice is, for the footer. */
  readonly legalNoticeUrl: string | null;
}

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

/** Only http(s), so that a mistyped setting can never become a script link on every page. */
function webAddress(raw: string | undefined): string | null {
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}

export function ownSite(): OwnSite | null {
  const name = env("SITE_NAME");
  return name ? { name, legalNoticeUrl: webAddress(env("LEGAL_NOTICE_URL")) } : null;
}

/** Who to write to about this site, in the middle of a sentence. We know nobody's address but our own. */
export const contactHere = (): string => (ownSite() ? "whoever runs this site" : CONTACT_EMAIL);

/** An own site signs people in by itself unless it was given another issuer (own-sign-in-env.ts). */
export const signsInByItself = (): boolean => ownSite() !== null && publicBaseUrl !== null && env("AUTH_ISSUER") === publicBaseUrl;

/** The first part of every address that belongs to delt.at and not to a site somebody runs themselves. */
export const DELTAT_PAGES = [
  "at",
  "compare",
  "contact",
  "demos",
  "docs",
  "embed",
  "embed-test",
  "impressum",
  "llms.txt",
  "new",
  "opengraph-image",
  "sitemap.xml",
  "templates",
  "tools",
] as const;

/** Whether an own site leaves this address out. */
export function notOnOwnSite(pathname: string): boolean {
  const [, first] = pathname.split("/");
  return DELTAT_PAGES.some((page) => page === first);
}
