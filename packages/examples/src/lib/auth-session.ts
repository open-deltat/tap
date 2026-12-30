import { cookies } from "next/headers";
import { OidcAdapter, type VerifiedPrincipal } from "@open-deltat/mcp";
import { stillSignedIn } from "./accounts-live";
import { authConfig, canonicalVerifier, setting } from "./auth-config";
import { CONTACT_COOKIE, PROFILE_COOKIE, SESSION_COOKIE } from "./session-cookies";

export { authConfig, canonicalPrincipalId, type AuthConfig } from "./auth-config";

// Optional, vendor-neutral sign-in for the demo. Configure any OIDC issuer through AUTH_* env and
// the dashboard lights up; configure nothing and the app runs without accounts, so nobody can
// create a calendar on it. No provider is named in this file: a self-hoster points AUTH_ISSUER at Rauthy, Keycloak,
// Auth0, WorkOS, whatever, and it works the same way. The settings themselves are in auth-config.ts.

/**
 * Only a path on this site is a safe place to go after sign-in. `new URL` decides that, because it is
 * what builds the redirect: it reads "\" as "/" and drops tabs and line breaks, so "/\evil.com" and
 * "/<tab>/evil.com" are other sites. What it made of the path is returned, never the raw text, and a
 * result that starts with "//" ("/.//evil.com") would be another site the next time it is resolved.
 */
export function safeReturnTo(raw: string | null | undefined, fallback = "/dashboard"): string {
  const here = "http://here.invalid";
  if (!raw?.startsWith("/") || !URL.canParse(raw, here)) return fallback;
  const { origin, pathname, search, hash } = new URL(raw, here);
  return origin === here && !pathname.startsWith("//") ? `${pathname}${search}${hash}` : fallback;
}

export { cookieSecure, SESSION_COOKIE, REFRESH_COOKIE, PROFILE_COOKIE, PKCE_COOKIE, CONTACT_COOKIE } from "./session-cookies";

export function authEnabled(): boolean {
  return authConfig() !== null;
}

type Verify = (token: string) => Promise<VerifiedPrincipal | null>;
const built: { verify: Verify | null } = { verify: null };

/** The session token verifier, built once sign-in is configured; null while it is not. */
function sessionVerifier(): Verify | null {
  if (built.verify) return built.verify;
  const config = authConfig();
  if (!config) return null;
  // Signed-in users share the public tenant with the anonymous secret-link flow.
  const adapter = new OidcAdapter({
    jwksUri: config.jwksUri,
    trustedIssuers: config.trustedIssuers,
    tenant: "public",
    // Bind the token to this app: a valid signature from the issuer is not enough, since the same
    // JWKS signs tokens minted for other clients/resources of that issuer. Providers that do not
    // stamp an audience leave AUTH_AUDIENCE unset and fall back to issuer-only trust.
    audience: setting("AUTH_AUDIENCE"),
  });
  // One person, one id, whichever of the provider's issuers signed the token (auth-config.ts).
  built.verify = stillSignedIn(canonicalVerifier((token) => adapter.verify(token), config));
  return built.verify;
}

/** The signed-in principal, or null. Fails closed on a missing, expired, or tampered cookie. */
export async function getSessionPrincipal(): Promise<VerifiedPrincipal | null> {
  return (await getSession())?.principal ?? null;
}

/**
 * The verified principal together with the token it was verified from, for the one call that needs
 * the token itself: userinfo, which answers only for the token's own subject.
 */
export async function getSession(): Promise<{ principal: VerifiedPrincipal; token: string } | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const principal = token ? await principalOf(token) : null;
  return token && principal ? { principal, token } : null;
}

/** Whose session token this is, or null when it is nobody's. */
export async function principalOf(token: string): Promise<VerifiedPrincipal | null> {
  return (await sessionVerifier()?.(token)) ?? null;
}

/**
 * Whether a session cookie is present, regardless of whether it verifies. Lets a page tell
 * "never signed in" (no cookie: send straight to sign-in) apart from "signed in but the token will
 * not verify" (cookie present: show a prompt, never a redirect loop).
 */
export async function hasSessionCookie(): Promise<boolean> {
  return (await cookies()).get(SESSION_COOKIE) !== undefined;
}

export interface DisplayProfile {
  initial: string;
  picture?: string;
}

/** Display-only identity for the nav avatar. Never used for authorization. */
export async function getDisplayProfile(): Promise<DisplayProfile | null> {
  const raw = (await cookies()).get(PROFILE_COOKIE)?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DisplayProfile>;
    const initial = typeof parsed.initial === "string" && parsed.initial ? parsed.initial : "U";
    const picture = typeof parsed.picture === "string" ? parsed.picture : undefined;
    return { initial: initial.slice(0, 1).toUpperCase(), picture };
  } catch {
    return null;
  }
}

export interface TokenGrant {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  /** Some providers (WorkOS User Management) return the person beside the tokens instead of an id_token. */
  user?: { email?: string; email_verified?: boolean; first_name?: string; last_name?: string; profile_picture_url?: string };
}

/** Exchange an authorization code (PKCE public client: no secret involved). */
export async function exchangeCode(code: string, codeVerifier: string): Promise<TokenGrant | null> {
  const config = authConfig();
  if (!config) return null;
  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      code,
      code_verifier: codeVerifier,
    }).toString(),
  });
  if (!res.ok) return null;
  const grant = (await res.json()) as Partial<TokenGrant>;
  return typeof grant.access_token === "string" ? (grant as TokenGrant) : null;
}

/**
 * Derive the display avatar from a token grant, provider-agnostically: a standard `id_token`'s
 * profile claims first, then a returned `user` object, else a generic fallback. Returns only an
 * initial and an optional picture URL, never anything sensitive.
 */
function idTokenClaims(idToken: string | undefined): Record<string, unknown> {
  if (!idToken) return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const asString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export function profileFromGrant(grant: TokenGrant): DisplayProfile {
  // Standard id_token profile claims first, then a returned user object as a fallback.
  const claims = idTokenClaims(grant.id_token);
  const user = grant.user ?? {};
  const name = asString(claims.name) ?? user.first_name;
  const email = asString(claims.email) ?? user.email;
  const picture = asString(claims.picture) ?? user.profile_picture_url;

  const initial = (name ?? email ?? "").trim().slice(0, 1).toUpperCase() || "U";
  return { initial, picture };
}

export interface SignInContact {
  name: string;
  email: string | null;
}

const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * The person's name and email as the sign-in grant states them: an id_token's claims first, then the
 * `user` object WorkOS's User Management API returns instead of one. For prefilling forms, which the
 * person can edit; not a verified contact (myContact is that).
 */
export function contactFromGrant(grant: TokenGrant): SignInContact | null {
  const claims = idTokenClaims(grant.id_token);
  const user = grant.user ?? {};
  const email = nonEmpty(claims.email) ?? nonEmpty(user.email) ?? null;
  const joined = [nonEmpty(claims.given_name) ?? nonEmpty(user.first_name), nonEmpty(claims.family_name) ?? nonEmpty(user.last_name)]
    .filter(Boolean)
    .join(" ");
  const name = nonEmpty(claims.name) ?? (joined || undefined);
  return name || email ? { name: name ?? "", email } : null;
}

/**
 * The address in a sign-in grant, and whether the provider says it belongs to the person. Read from
 * the provider's own answer only: the contact cookie made from it can be edited by its holder.
 */
export function addressFromGrant(grant: TokenGrant): { email: string | null; emailVerified: boolean } {
  const claims = idTokenClaims(grant.id_token);
  const source = nonEmpty(claims.email) ? claims : (grant.user ?? {});
  return { email: nonEmpty(source.email) ?? null, emailVerified: source.email_verified === true };
}

/** The value of the contact cookie: bound to the token's subject, so another session never reads it. */
export function contactCookieValue(grant: TokenGrant): string | null {
  const contact = contactFromGrant(grant);
  const sub = nonEmpty(idTokenClaims(grant.access_token).sub);
  return contact && sub ? JSON.stringify({ sub, ...contact }) : null;
}

/**
 * The contact kept at sign-in, if it belongs to this session's subject. Anything else (no cookie, a
 * different person's, a malformed one) is nothing: the form starts empty, as it would signed out.
 */
export function readSignInContact(value: string | undefined, sub: string): SignInContact | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return null;
    const r: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
    if (r.sub !== sub || typeof r.name !== "string" || !(r.email === null || typeof r.email === "string")) return null;
    return { name: r.name, email: r.email };
  } catch {
    return null;
  }
}

/** The signed-in visitor's name and email for prefilling, read from what sign-in kept; no network. */
export async function getSignInContact(): Promise<SignInContact | null> {
  const principal = await getSessionPrincipal();
  if (!principal?.sub) return null;
  return readSignInContact((await cookies()).get(CONTACT_COOKIE)?.value, principal.sub);
}
