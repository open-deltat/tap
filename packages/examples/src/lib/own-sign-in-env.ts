import { ownSite } from "./own-site";
import { publicBaseUrlFrom } from "./public-base-url";

// Import this FIRST in server.ts. An own site without another issuer is its own: this fills in the
// AUTH_* settings that somebody using Keycloak or WorkOS would type, before any module reads them, so
// the rest of the app has one kind of sign-in and does not know the difference.

/** The site's own client id at its own sign-in. */
export const SITE_CLIENT_ID = "site";

export function ownSignInEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const base = publicBaseUrlFrom(env.PUBLIC_BASE_URL);
  if (!base) throw new Error("SITE_NAME is set, so PUBLIC_BASE_URL has to be the address people open, for example https://book.example.org");
  if (Buffer.from(env.SESSION_SECRET?.trim() ?? "", "base64").length !== 32) {
    throw new Error("SITE_NAME is set, so SESSION_SECRET has to be 32 random bytes in base64: openssl rand -base64 32");
  }
  // The app asks itself, so these do not depend on the server reaching its own public address.
  const self = `http://127.0.0.1:${env.PORT?.trim() || "3000"}`;
  return {
    AUTH_ISSUER: base,
    AUTH_CLIENT_ID: SITE_CLIENT_ID,
    AUTH_TOKEN_URL: `${self}/oauth2/token`,
    AUTH_JWKS_URI: `${self}/oauth2/jwks`,
    AUTH_USERINFO_URL: `${self}/oauth2/userinfo`,
    AUTH_AUDIENCE: base,
    AUTH_MCP_AUDIENCE: `${base}/mcp`,
  };
}

if (ownSite() && !process.env.AUTH_ISSUER?.trim()) Object.assign(process.env, ownSignInEnv(process.env));
