import { namesHost } from "./name-address";

// The sign-in cookies, in a module with no request context so the proxy can share them with the app.

/**
 * Cookies must not travel in cleartext outside local development. The exception is a site whose
 * operator gave it an http address, to try it at home: browsers drop a secure cookie there, and
 * nobody could sign in.
 */
export const cookieSecure = process.env.NODE_ENV === "production" && !process.env.PUBLIC_BASE_URL?.trim().startsWith("http://");

/**
 * Where names have addresses of their own (name-address.ts), whoever signed in on delt.at is signed in
 * on club.delt.at too, so these cookies go to every host under delt.at. That is safe only while every
 * one of them is this app: whatever else ran there would get everybody's session. Undefined: only the
 * host that set them.
 */
export const cookieDomain = namesHost() ?? undefined;
/** Under names of their own then. A cookie from before, for delt.at alone, would stay in front of the new one and survive signing out. */
const everywhere = (name: string) => (cookieDomain ? `${name}_all` : name);

export const SESSION_COOKIE = everywhere("dt_session");
/** The refresh token, sealed with SESSION_SECRET (session-refresh.ts). Absent without that secret. */
export const REFRESH_COOKIE = everywhere("dt_refresh");
export const PROFILE_COOKIE = everywhere("dt_profile"); // display-only: an initial and optional avatar URL
export const PKCE_COOKIE = "dt_pkce";
/** The signed-in person's name and email from the sign-in grant, for prefilling forms (httpOnly). */
export const CONTACT_COOKIE = everywhere("dt_contact");

/** For taking one away: a browser keeps a cookie unless it is told the same host and path it was set with. */
export const gone = (name: string) => ({ name, path: "/", domain: cookieDomain });
/** Set by the site's own sign-in (own-sign-in.ts), where it has one: who is signed in there. */
export const ACCOUNT_COOKIE = "dt_account";
