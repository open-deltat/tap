// The sign-in cookies, in a module with no request context so the proxy can share them with the app.

/**
 * Cookies must not travel in cleartext outside local development. The exception is a site whose
 * operator gave it an http address, to try it at home: browsers drop a secure cookie there, and
 * nobody could sign in.
 */
export const cookieSecure = process.env.NODE_ENV === "production" && !process.env.PUBLIC_BASE_URL?.trim().startsWith("http://");

export const SESSION_COOKIE = "dt_session";
/** The refresh token, sealed with SESSION_SECRET (session-refresh.ts). Absent without that secret. */
export const REFRESH_COOKIE = "dt_refresh";
export const PROFILE_COOKIE = "dt_profile"; // display-only: an initial and optional avatar URL
export const PKCE_COOKIE = "dt_pkce";
/** The signed-in person's name and email from the sign-in grant, for prefilling forms (httpOnly). */
export const CONTACT_COOKIE = "dt_contact";
/** Set by the site's own sign-in (own-sign-in.ts), where it has one: who is signed in there. */
export const ACCOUNT_COOKIE = "dt_account";
