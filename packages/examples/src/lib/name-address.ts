import { nameOfHost, nameProblem } from "./name-rules";
import { publicBaseUrlFrom } from "./public-base-url";

// Where the page of a name is: https://delt.at/at/club, or https://club.delt.at once NAME_SUBDOMAINS=1
// says that those addresses lead here. The record at the DNS provider and the certificate they need are
// in docs/names.md. Without a request context, so that the proxy can share it.

/** The first part of the address of every page of a name. */
export const NAME_PAGES = "at";

/** Set by the proxy on a request for such a page. The layout around every page cannot see the path, and leaves our own bar and visitor counts away. */
export const NAME_PAGE_HEADER = "x-name-page";

const base = (): URL | null => {
  const url = publicBaseUrlFrom(process.env.PUBLIC_BASE_URL);
  return url === null ? null : new URL(url);
};

/** The host names are put in front of, or null while they are not. */
export const namesHost = (): string | null => (process.env.NAME_SUBDOMAINS?.trim() === "1" ? (base()?.hostname ?? null) : null);

export function nameAddress(name: string): string {
  const url = base();
  if (!url) return `/${NAME_PAGES}/${name}`;
  return namesHost() ? `${url.protocol}//${name}.${url.host}` : `${url.origin}/${NAME_PAGES}/${name}`;
}

/** Whether this host is a name's and not the site's own. */
export function isNameHost(host: string | null): boolean {
  const names = namesHost();
  return names !== null && nameOfHost(host, names) !== null;
}

/** What the page of a name needs from the site around it. */
const SHARED_FILES: readonly string[] = ["/api/holds/release", "/icon.png", "/apple-icon.png", "/favicon.ico", "/robots.txt"];

export type NameRoute =
  | { readonly kind: "pass" }
  /** Answer with the page at this path, and leave the address as it is. */
  | { readonly kind: "show"; readonly path: string }
  | { readonly kind: "go"; readonly to: string };

/**
 * Where a request belongs once names have addresses of their own. `club.delt.at` shows the pages of
 * `club` and nothing else of the site, so that no page of ours can pass for part of theirs, and
 * `delt.at/at/club` leads there. Signing in always happens on delt.at itself.
 */
export function routeName(host: string | null, pathname: string): NameRoute {
  const [names, site] = [namesHost(), base()];
  if (names === null || site === null) return { kind: "pass" };
  const [, first, second, ...rest] = pathname.split("/");
  const shortOf = (name: string): NameRoute => ({ kind: "go", to: [nameAddress(name), ...rest].join("/") });

  const name = nameOfHost(host, names);
  if (name === null) {
    if (first === NAME_PAGES && second && nameProblem(second) === null) return shortOf(second);
    const [asked = ""] = (host ?? "").toLowerCase().split(":");
    return asked.endsWith(`.${names}`) ? { kind: "go", to: site.origin + pathname } : { kind: "pass" };
  }
  if (first === "_next" || SHARED_FILES.includes(pathname)) return { kind: "pass" };
  if (pathname === "/") return { kind: "show", path: `/${NAME_PAGES}/${name}` };
  if (pathname === "/bookings" || (first === "b" && second && rest.length === 0)) return { kind: "show", path: `/${NAME_PAGES}/${name}${pathname}` };
  if (first === NAME_PAGES && second === name) return shortOf(name);
  return { kind: "go", to: site.origin + pathname };
}
